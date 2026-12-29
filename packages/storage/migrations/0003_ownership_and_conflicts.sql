CREATE TABLE `conflicts` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`key` text NOT NULL,
	`type` text NOT NULL,
	`severity` text NOT NULL,
	`affected_tasks` text NOT NULL,
	`affected_workspaces` text NOT NULL,
	`affected_files` text NOT NULL,
	`description` text NOT NULL,
	`status` text NOT NULL,
	`revision` integer NOT NULL,
	`created_at` text NOT NULL,
	`resolved_at` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "conflicts_type_valid" CHECK("conflicts"."type" IN ('file_overlap', 'merge_conflict', 'ownership_overlap', 'dependency_conflict', 'stale_base')),
	CONSTRAINT "conflicts_severity_valid" CHECK("conflicts"."severity" IN ('low', 'medium', 'high')),
	CONSTRAINT "conflicts_status_valid" CHECK("conflicts"."status" IN ('open', 'resolved', 'ignored')),
	CONSTRAINT "conflicts_resolved_at_matches_status" CHECK(("conflicts"."status" = 'resolved') = ("conflicts"."resolved_at" IS NOT NULL))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `conflicts_one_unresolved_per_key` ON `conflicts` (`project_id`,`key`) WHERE status <> 'resolved';--> statement-breakpoint
CREATE INDEX `conflicts_project_status` ON `conflicts` (`project_id`,`status`);--> statement-breakpoint
CREATE TABLE `file_ownerships` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`task_id` text NOT NULL,
	`agent_id` text,
	`path_pattern` text NOT NULL,
	`ownership_type` text NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "file_ownerships_type_valid" CHECK("file_ownerships"."ownership_type" IN ('exclusive', 'shared', 'advisory'))
) STRICT;
--> statement-breakpoint
CREATE INDEX `file_ownerships_project` ON `file_ownerships` (`project_id`);--> statement-breakpoint
CREATE INDEX `file_ownerships_task` ON `file_ownerships` (`task_id`);