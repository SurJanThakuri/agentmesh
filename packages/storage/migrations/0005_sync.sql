CREATE TABLE `sync_positions` (
	`project_id` text PRIMARY KEY NOT NULL,
	`server_url` text NOT NULL,
	`cursor` integer NOT NULL,
	`needs_complete_state` integer NOT NULL,
	`last_synced_at` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "sync_positions_cursor_valid" CHECK("sync_positions"."cursor" >= 0)
) STRICT;
--> statement-breakpoint
ALTER TABLE `outbox` ADD `dismissed_at` text;