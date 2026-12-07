"use client";
import type * as React from "react";

import { Avatar, AvatarFallback, AvatarImage } from "./avatar.tsx";
import { cn } from "./utils.ts";

/** The UI only needs image and initials; each app owns its person record. */
export interface AvatarPerson {
	readonly initials: string;
	readonly avatar?: string | null;
}

export interface PersonAvatarProps {
	readonly person: AvatarPerson;
	readonly className?: string;
	/** Use when no adjacent text identifies the person. */
	readonly label?: string;
}

export function PersonAvatar({
	person,
	className,
	label,
}: PersonAvatarProps): React.ReactNode {
	return (
		<Avatar
			className={cn("size-6", className)}
			role={label ? "img" : undefined}
			aria-label={label}
		>
			{person.avatar && <AvatarImage src={person.avatar} alt="" />}
			<AvatarFallback className="bg-secondary font-mono text-[10px] text-muted-foreground">
				{person.initials}
			</AvatarFallback>
		</Avatar>
	);
}
