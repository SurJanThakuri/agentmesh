CREATE TABLE `workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`task_id` text,
	`agent_id` text,
	`name` text NOT NULL,
	`path` text NOT NULL,
	`branch_name` text NOT NULL,
	`base_commit` text NOT NULL,
	`status` text NOT NULL,
	`revision` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workspaces_status_valid" CHECK("workspaces"."status" IN ('creating', 'active', 'dirty', 'ready_for_integration', 'integrated', 'failed', 'archived'))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `workspaces_project_name_unique` ON `workspaces` (`project_id`,`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `workspaces_path_unique` ON `workspaces` (`path`);