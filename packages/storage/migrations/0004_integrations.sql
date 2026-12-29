CREATE TABLE `integrations` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`target_branch` text NOT NULL,
	`base_commit` text NOT NULL,
	`sources` text NOT NULL,
	`status` text NOT NULL,
	`issues` text NOT NULL,
	`result_commit` text,
	`checks` text NOT NULL,
	`worktree_path` text,
	`approved_by` text,
	`revision` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "integrations_status_valid" CHECK("integrations"."status" IN ('planned', 'validating', 'ready', 'conflicted', 'approved', 'completed', 'failed', 'rolled_back')),
	CONSTRAINT "integrations_approval_recorded" CHECK("integrations"."status" NOT IN ('approved', 'completed', 'rolled_back') OR ("integrations"."approved_by" IS NOT NULL AND "integrations"."result_commit" IS NOT NULL))
) STRICT;
--> statement-breakpoint
CREATE INDEX `integrations_project` ON `integrations` (`project_id`,`created_at`);