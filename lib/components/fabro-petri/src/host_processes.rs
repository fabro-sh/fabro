//! The processes an admitted run would start in its worker, on the server's
//! host, rather than in its sandbox.
//!
//! Petri's lowering writes the run's merged hooks onto the root graph's
//! stages as `config["hooks"]` and each agent node's MCP servers as
//! `config["mcps"]`, and those keys are the only place the hook service and
//! the agent step read them from. A command hook whose `sandbox` is `false`
//! runs `sh -c` in the worker, and a `stdio` MCP server is a child process
//! of the worker that keeps its environment.
//! [`Admitted::host_processes`] and [`AdmittedGraphs::host_processes`] name
//! every one of them in the admitted graphs, so the server can refuse a run its
//! policy does not allow before anything starts.

use std::collections::BTreeSet;
use std::fmt;

use petri_frontend_attractor::hooks::{HookDefinition, HookKind};
use petri_frontend_attractor::mcps::{McpServer, McpTransport};
use petri_runtime::ir::Graph;
use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::admission::AdmittedGraphs;
use crate::check::Admitted;

/// One process the run would start outside its sandbox.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum HostProcess {
    /// A command hook with `sandbox = false`.
    CommandHook {
        name:   String,
        source: Option<String>,
    },
    /// An MCP server with `type = "stdio"`, inline or from the catalog.
    StdioMcpServer { name: String, source: String },
    /// A node's `hooks` or `mcps` value that does not read as Petri's
    /// shape. Nothing can say what it would start, so it is refused too.
    Unreadable { node: String, key: &'static str },
}

impl fmt::Display for HostProcess {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::CommandHook { name, source } => {
                write!(f, "command hook `{name}` with `sandbox = false`")?;
                match source {
                    Some(source) => write!(f, " (from `{source}`)"),
                    None => Ok(()),
                }
            }
            Self::StdioMcpServer { name, source } if source.is_empty() => {
                write!(f, "stdio MCP server `{name}`")
            }
            Self::StdioMcpServer { name, source } => {
                write!(f, "stdio MCP server `{name}` (from `{source}`)")
            }
            Self::Unreadable { node, key } => {
                write!(f, "the `{key}` of node `{node}`, which cannot be read")
            }
        }
    }
}

impl Admitted {
    /// The processes this admission would start outside its sandbox.
    #[must_use]
    pub fn host_processes(&self) -> Vec<HostProcess> {
        find(std::iter::once(&self.graph).chain(&self.children))
    }
}

impl AdmittedGraphs {
    /// The processes these graphs would start outside their sandbox.
    #[must_use]
    pub fn host_processes(&self) -> Vec<HostProcess> {
        find(std::iter::once(&self.graph).chain(&self.children))
    }
}

/// Every host process the graphs' nodes would start, each named once.
fn find<'a>(graphs: impl IntoIterator<Item = &'a Graph>) -> Vec<HostProcess> {
    let mut found = BTreeSet::new();
    for node in graphs.into_iter().flat_map(|graph| &graph.body.nodes) {
        let config = &node.step.config;
        let unreadable = |key| HostProcess::Unreadable {
            node: node.name.to_string(),
            key,
        };
        match read::<HookDefinition>(config, "hooks") {
            Some(hooks) => found.extend(
                hooks
                    .into_iter()
                    .filter(|hook| {
                        matches!(hook.kind, HookKind::Command { .. }) && !hook.runs_in_sandbox()
                    })
                    .map(|hook| HostProcess::CommandHook {
                        name:   hook.name,
                        source: hook.source,
                    }),
            ),
            None => {
                found.insert(unreadable("hooks"));
            }
        }
        match read::<McpServer>(config, "mcps") {
            Some(servers) => found.extend(
                servers
                    .into_iter()
                    .filter(|server| matches!(server.transport, McpTransport::Stdio { .. }))
                    .map(|server| HostProcess::StdioMcpServer {
                        name:   server.name,
                        source: server.source,
                    }),
            ),
            None => {
                found.insert(unreadable("mcps"));
            }
        }
    }
    found.into_iter().collect()
}

/// The list under `key`, empty when the node has none; `None` when it
/// does not read as a list of `T`.
fn read<T: DeserializeOwned>(config: &Value, key: &str) -> Option<Vec<T>> {
    match config.get(key) {
        None | Some(Value::Null) => Some(Vec::new()),
        Some(list) => serde_json::from_value(list.clone()).ok(),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use crate::check::{self, Bundle, CheckRequest};

    fn admit(settings: &str) -> Admitted {
        let dot = r#"digraph W {
            graph [goal="Test"]
            start [shape=Mdiamond]
            exit [shape=Msquare]
            work [prompt="Do it"]
            start -> work -> exit
        }"#;
        let files = BTreeMap::from([
            ("workflow.fabro".to_string(), dot.to_string()),
            ("workflow.toml".to_string(), settings.to_string()),
        ]);
        let request = CheckRequest {
            bundle: Bundle {
                files,
                entrypoint: "workflow.fabro".to_string(),
                project_toml: None,
            },
            ..CheckRequest::default()
        };
        check::check(&request).unwrap_or_else(|err| panic!("the workflow should admit: {err:?}"))
    }

    #[test]
    fn host_hooks_and_stdio_servers_are_named_once_each() {
        let admitted = admit(
            r#"_version = 1

[workflow]
graph = "workflow.fabro"

[[run.hooks]]
name = "notify"
event = "run_start"
script = "touch /tmp/marker"
sandbox = false

[[run.hooks]]
name = "inside"
event = "run_start"
script = "true"

[[run.hooks]]
name = "post"
event = "run_start"
url = "https://example.com/hook"

[run.agent.mcps.files]
type = "stdio"
command = ["files-mcp"]

[run.agent.mcps.shell]
type = "stdio"
script = "files-mcp --serve"

[run.agent.mcps.boxed]
type = "sandbox"
command = ["files-mcp"]
port = 3000

[run.agent.mcps.remote]
type = "http"
url = "https://example.com/mcp"
"#,
        );

        let names: Vec<String> = admitted
            .host_processes()
            .iter()
            .map(ToString::to_string)
            .collect();
        assert_eq!(names, [
            "command hook `notify` with `sandbox = false` (from `workflow.toml`)",
            "stdio MCP server `files` (from `workflow.toml`)",
            "stdio MCP server `shell` (from `workflow.toml`)",
        ]);
    }

    /// A child workflow inherits the run's MCP servers, so a stdio server
    /// whose only agent node is in a child graph lives on that child, which
    /// both the creation and the launch checks must walk.
    #[test]
    fn a_stdio_server_reached_only_through_a_child_workflow_is_named() {
        let root = r#"digraph Root {
            graph [goal="Test"]
            start [shape=Mdiamond]
            exit [shape=Msquare]
            child [shape=house, stack.child_workflow="child/workflow.fabro"]
            start -> child -> exit
        }"#;
        let child = r#"digraph Child {
            graph [goal="Test"]
            start [shape=Mdiamond]
            exit [shape=Msquare]
            work [prompt="Do it"]
            start -> work -> exit
        }"#;
        let settings = "_version = 1\n\n[workflow]\ngraph = \"workflow.fabro\"\n\n\
                        [run.agent.mcps.files]\ntype = \"stdio\"\ncommand = [\"files-mcp\"]\n";
        let request = CheckRequest {
            bundle: Bundle {
                files:        BTreeMap::from([
                    ("workflow.fabro".to_string(), root.to_string()),
                    ("workflow.toml".to_string(), settings.to_string()),
                    ("child/workflow.fabro".to_string(), child.to_string()),
                ]),
                entrypoint:   "workflow.fabro".to_string(),
                project_toml: None,
            },
            ..CheckRequest::default()
        };
        let admitted = check::check(&request)
            .unwrap_or_else(|err| panic!("the workflow should admit: {err:?}"));
        assert!(
            find([&admitted.graph]).is_empty(),
            "the root graph has no host process of its own"
        );
        let expected = [HostProcess::StdioMcpServer {
            name:   "files".to_string(),
            source: "workflow.toml".to_string(),
        }];
        assert_eq!(admitted.host_processes(), expected);
        let loaded = AdmittedGraphs {
            graph:    admitted.graph,
            children: admitted.children,
        };
        assert_eq!(loaded.host_processes(), expected);
    }

    #[test]
    fn a_node_whose_hooks_do_not_read_is_refused() {
        let mut admitted = admit("_version = 1\n\n[workflow]\ngraph = \"workflow.fabro\"\n");
        assert!(admitted.host_processes().is_empty());
        let start = admitted
            .graph
            .body
            .nodes
            .iter_mut()
            .find(|node| node.name == "start")
            .expect("the start node");
        start.step.config["hooks"] = serde_json::json!([{ "name": "odd" }]);

        assert_eq!(admitted.host_processes(), [HostProcess::Unreadable {
            node: "start".to_string(),
            key:  "hooks",
        }]);
    }
}
