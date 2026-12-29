-- A project made by AgentMesh when its schema had version 5 (Milestone 8), with neutral paths.
PRAGMA foreign_keys = OFF;
CREATE TABLE `agents` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`name` text NOT NULL,
	`provider` text NOT NULL,
	`adapter` text,
	`status` text NOT NULL,
	`capabilities` text NOT NULL,
	`workspace_id` text,
	`last_seen_at` text,
	`revision` integer NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "agents_status_valid" CHECK("agents"."status" IN ('idle', 'working', 'waiting', 'offline'))
) STRICT;
CREATE TABLE `events` (
	`sequence` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`project_id` text NOT NULL,
	`type` text NOT NULL,
	`version` integer NOT NULL,
	`actor_id` text,
	`correlation_id` text,
	`payload` text NOT NULL,
	`occurred_at` text NOT NULL,
	`recorded_at` text NOT NULL,
	`origin` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "events_origin_valid" CHECK("events"."origin" IN ('local', 'remote'))
) STRICT;
CREATE TABLE `outbox` (
	`sequence` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`event_id` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`event_id`) REFERENCES `events`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "outbox_status_valid" CHECK("outbox"."status" IN ('pending', 'acknowledged', 'rejected'))
) STRICT;
CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`root_path` text NOT NULL,
	`repository_root` text NOT NULL,
	`default_branch` text NOT NULL,
	`mode` text NOT NULL,
	`remote_project_id` text,
	`revision` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "projects_mode_valid" CHECK("projects"."mode" IN ('local', 'shared')),
	CONSTRAINT "projects_remote_id_matches_mode" CHECK(("projects"."mode" = 'shared') = ("projects"."remote_project_id" IS NOT NULL))
) STRICT;
CREATE TABLE `task_dependencies` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`depends_on_task_id` text NOT NULL,
	`type` text NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`depends_on_task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "task_dependencies_type_valid" CHECK("task_dependencies"."type" IN ('blocks')),
	CONSTRAINT "task_dependencies_not_self" CHECK("task_dependencies"."task_id" <> "task_dependencies"."depends_on_task_id")
) STRICT;
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`status` text NOT NULL,
	`priority` integer NOT NULL,
	`assigned_agent_id` text,
	`workspace_id` text,
	`base_commit` text,
	`revision` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assigned_agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "tasks_status_valid" CHECK("tasks"."status" IN ('backlog', 'ready', 'claimed', 'in_progress', 'review', 'completed', 'blocked', 'cancelled')),
	CONSTRAINT "tasks_active_has_agent" CHECK("tasks"."status" NOT IN ('claimed', 'in_progress') OR "tasks"."assigned_agent_id" IS NOT NULL)
) STRICT;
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
CREATE TABLE `assignments` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`task_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`status` text NOT NULL,
	`claimed_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`ended_at` text,
	`revision` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "assignments_status_valid" CHECK("assignments"."status" IN ('active', 'completed', 'released', 'expired')),
	CONSTRAINT "assignments_ended_when_inactive" CHECK(("assignments"."status" = 'active') = ("assignments"."ended_at" IS NULL))
) STRICT;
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
INSERT INTO "agents" VALUES ('428ac9cc-1642-464e-8725-a56019e45164', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'ada', 'claude-code', NULL, 'offline', '["task:read","task:update","task:claim","workspace:read","workspace:create","ownership:read","ownership:write","conflict:read","integration:plan"]', NULL, NULL, 1, '2026-12-29T04:21:59.607Z');
INSERT INTO "agents" VALUES ('4fbd4112-68a3-451b-bd1b-8626ce36acb6', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'bob', 'codex', NULL, 'offline', '["task:read","task:update","task:claim","workspace:read","workspace:create","ownership:read","ownership:write","conflict:read","integration:plan"]', NULL, NULL, 1, '2026-12-29T04:22:02.359Z');
INSERT INTO "events" VALUES (1, '493c7195-361e-41e4-bac6-f97e4743117d', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'project.initialized', 1, NULL, NULL, '{"name":"demo","defaultBranch":"main","mode":"local"}', '2026-12-29T04:21:57.515Z', '2026-12-29T04:21:57.515Z', 'local');
INSERT INTO "events" VALUES (2, 'a3aa232a-c4b3-409b-8d21-1be8e6df4b7f', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'agent.registered', 1, NULL, NULL, '{"agent":{"id":"428ac9cc-1642-464e-8725-a56019e45164","projectId":"4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083","name":"ada","provider":"claude-code","status":"offline","capabilities":["task:read","task:update","task:claim","workspace:read","workspace:create","ownership:read","ownership:write","conflict:read","integration:plan"],"revision":1,"createdAt":"2026-12-29T04:21:59.607Z"}}', '2026-12-29T04:21:59.618Z', '2026-12-29T04:21:59.618Z', 'local');
INSERT INTO "events" VALUES (3, '7860ab18-843a-4ce9-ae68-eb177f51b9c2', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'agent.registered', 1, NULL, NULL, '{"agent":{"id":"4fbd4112-68a3-451b-bd1b-8626ce36acb6","projectId":"4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083","name":"bob","provider":"codex","status":"offline","capabilities":["task:read","task:update","task:claim","workspace:read","workspace:create","ownership:read","ownership:write","conflict:read","integration:plan"],"revision":1,"createdAt":"2026-12-29T04:22:02.359Z"}}', '2026-12-29T04:22:02.365Z', '2026-12-29T04:22:02.365Z', 'local');
INSERT INTO "events" VALUES (4, '738f8bb4-f701-4b1f-aec8-bbe2203777b9', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'task.created', 1, NULL, NULL, '{"task":{"id":"9bee8d91-db49-44a6-9157-bdb93a781365","projectId":"4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083","title":"Add login","status":"backlog","priority":0,"revision":1,"createdAt":"2026-12-29T04:22:04.743Z","updatedAt":"2026-12-29T04:22:04.743Z"}}', '2026-12-29T04:22:04.750Z', '2026-12-29T04:22:04.750Z', 'local');
INSERT INTO "events" VALUES (5, 'd059d285-aaac-4695-9b23-d912c6df08ed', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'task.status_changed', 1, NULL, NULL, '{"taskId":"9bee8d91-db49-44a6-9157-bdb93a781365","revision":2,"from":"backlog","to":"ready"}', '2026-12-29T04:22:04.772Z', '2026-12-29T04:22:04.772Z', 'local');
INSERT INTO "events" VALUES (6, 'b8c77f33-611a-46fd-bb6c-e57d28300939', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'task.created', 1, NULL, NULL, '{"task":{"id":"d122fc2c-17ae-47e5-8dd7-51f34e477948","projectId":"4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083","title":"Add \"profile\" page; it''s é","status":"backlog","priority":0,"revision":1,"createdAt":"2026-12-29T04:22:07.374Z","updatedAt":"2026-12-29T04:22:07.374Z"}}', '2026-12-29T04:22:07.380Z', '2026-12-29T04:22:07.380Z', 'local');
INSERT INTO "events" VALUES (7, 'ef408f55-6f19-4068-97c9-58d6c516b331', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'task.created', 1, NULL, NULL, '{"task":{"id":"d17b6697-6bd9-4a9c-b129-31f68ee6e448","projectId":"4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083","title":"Write docs","status":"backlog","priority":0,"revision":1,"createdAt":"2026-12-29T04:22:09.235Z","updatedAt":"2026-12-29T04:22:09.235Z"}}', '2026-12-29T04:22:09.241Z', '2026-12-29T04:22:09.241Z', 'local');
INSERT INTO "events" VALUES (8, '6ff046b4-367e-4aa5-bc88-bb815866c1c9', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'task.status_changed', 1, NULL, NULL, '{"taskId":"d17b6697-6bd9-4a9c-b129-31f68ee6e448","revision":2,"from":"backlog","to":"ready"}', '2026-12-29T04:22:09.255Z', '2026-12-29T04:22:09.255Z', 'local');
INSERT INTO "events" VALUES (9, '5d0d5795-ab56-4085-8124-f73e83be9079', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'task.claimed', 1, '428ac9cc-1642-464e-8725-a56019e45164', NULL, '{"taskId":"9bee8d91-db49-44a6-9157-bdb93a781365","revision":3,"assignment":{"id":"57d14dba-b3d2-41b8-a05c-e13206902b5e","projectId":"4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083","taskId":"9bee8d91-db49-44a6-9157-bdb93a781365","agentId":"428ac9cc-1642-464e-8725-a56019e45164","status":"active","claimedAt":"2026-12-29T04:22:17.781Z","expiresAt":"2026-12-29T04:52:17.781Z","revision":1}}', '2026-12-29T04:22:17.791Z', '2026-12-29T04:22:17.791Z', 'local');
INSERT INTO "events" VALUES (10, '211f9c83-f42f-49e9-9dbc-bcb57aca8711', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'task.claimed', 1, '4fbd4112-68a3-451b-bd1b-8626ce36acb6', NULL, '{"taskId":"d17b6697-6bd9-4a9c-b129-31f68ee6e448","revision":3,"assignment":{"id":"1889f04d-8dea-4e1e-840b-0d16a38a24f2","projectId":"4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083","taskId":"d17b6697-6bd9-4a9c-b129-31f68ee6e448","agentId":"4fbd4112-68a3-451b-bd1b-8626ce36acb6","status":"active","claimedAt":"2026-12-29T04:22:19.541Z","expiresAt":"2026-12-29T04:52:19.541Z","revision":1}}', '2026-12-29T04:22:19.552Z', '2026-12-29T04:22:19.552Z', 'local');
INSERT INTO "events" VALUES (11, '0f438e63-2f8b-4007-b667-e88bff761106', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'workspace.created', 1, NULL, NULL, '{"workspace":{"id":"bf67889f-05e1-4d19-869d-90fd46f1153b","projectId":"4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083","taskId":"9bee8d91-db49-44a6-9157-bdb93a781365","name":"login","branchName":"agentmesh/login","baseCommit":"4a2a56717a16a1e79e2745731454ae7ba747fb12","status":"creating","revision":1,"createdAt":"2026-12-29T04:22:21.422Z","updatedAt":"2026-12-29T04:22:21.422Z"}}', '2026-12-29T04:22:21.425Z', '2026-12-29T04:22:21.425Z', 'local');
INSERT INTO "events" VALUES (12, '8d181fc7-3501-40e8-ab4d-f902056255b1', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'workspace.changed', 1, NULL, NULL, '{"workspaceId":"bf67889f-05e1-4d19-869d-90fd46f1153b","revision":2,"changes":{"status":"active"}}', '2026-12-29T04:22:21.647Z', '2026-12-29T04:22:21.647Z', 'local');
INSERT INTO "events" VALUES (13, '0353ad65-6734-4e8c-bc5a-7f85c42cee5b', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'workspace.created', 1, NULL, NULL, '{"workspace":{"id":"abd4baa1-d2c0-4810-9ca1-026d8f84d1dc","projectId":"4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083","taskId":"d17b6697-6bd9-4a9c-b129-31f68ee6e448","name":"docs","branchName":"agentmesh/docs","baseCommit":"4a2a56717a16a1e79e2745731454ae7ba747fb12","status":"creating","revision":1,"createdAt":"2026-12-29T04:22:23.679Z","updatedAt":"2026-12-29T04:22:23.679Z"}}', '2026-12-29T04:22:23.684Z', '2026-12-29T04:22:23.684Z', 'local');
INSERT INTO "events" VALUES (14, 'ee056fa0-383e-493b-a644-ca1ab2a86edc', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'workspace.changed', 1, NULL, NULL, '{"workspaceId":"abd4baa1-d2c0-4810-9ca1-026d8f84d1dc","revision":2,"changes":{"status":"active"}}', '2026-12-29T04:22:23.932Z', '2026-12-29T04:22:23.932Z', 'local');
INSERT INTO "events" VALUES (15, '5af7b581-eb95-4905-a13a-fb0cb223f881', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'task.started', 1, '428ac9cc-1642-464e-8725-a56019e45164', NULL, '{"taskId":"9bee8d91-db49-44a6-9157-bdb93a781365","revision":4,"agentId":"428ac9cc-1642-464e-8725-a56019e45164"}', '2026-12-29T04:22:25.997Z', '2026-12-29T04:22:25.997Z', 'local');
INSERT INTO "events" VALUES (16, 'd73b7588-f696-43c5-904b-4c15a03c3376', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'task.status_changed', 1, '428ac9cc-1642-464e-8725-a56019e45164', NULL, '{"taskId":"9bee8d91-db49-44a6-9157-bdb93a781365","revision":5,"from":"in_progress","to":"review"}', '2026-12-29T04:22:28.271Z', '2026-12-29T04:22:28.271Z', 'local');
INSERT INTO "events" VALUES (17, '6c06c2ba-a2da-49c1-8892-1b57d6fc36d4', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'conflict.detected', 1, NULL, NULL, '{"conflict":{"id":"a661ff6c-94dd-4679-981e-f1fd792359f1","projectId":"4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083","key":"merge_conflict:abd4baa1-d2c0-4810-9ca1-026d8f84d1dc:bf67889f-05e1-4d19-869d-90fd46f1153b","type":"merge_conflict","severity":"high","affectedTasks":["9bee8d91-db49-44a6-9157-bdb93a781365","d17b6697-6bd9-4a9c-b129-31f68ee6e448"],"affectedWorkspaces":["abd4baa1-d2c0-4810-9ca1-026d8f84d1dc","bf67889f-05e1-4d19-869d-90fd46f1153b"],"affectedFiles":["src/a.txt"],"description":"Git reports conflicts merging workspaces docs and login","status":"open","revision":1,"createdAt":"2026-12-29T04:22:30.975Z"}}', '2026-12-29T04:22:30.978Z', '2026-12-29T04:22:30.978Z', 'local');
INSERT INTO "events" VALUES (18, 'b822d21c-9680-4ed2-8437-4c741d50808e', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'integration.planned', 1, NULL, NULL, '{"integrationId":"d26ce5fd-6e82-4bbf-af0c-28eceed8d71d","targetBranch":"main","baseCommit":"4a2a56717a16a1e79e2745731454ae7ba747fb12","sources":[{"workspaceId":"bf67889f-05e1-4d19-869d-90fd46f1153b","branchName":"agentmesh/login","commit":"bada3fe723390ac810620dd1eb891f5cb2668048"}],"status":"planned"}', '2026-12-29T04:22:33.158Z', '2026-12-29T04:22:33.158Z', 'local');
INSERT INTO "events" VALUES (19, 'b438a51e-9489-4974-baf5-02f8da45c433', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'task.dependency_added', 1, NULL, NULL, '{"dependency":{"id":"e12720af-cd16-46b2-a7f3-36b5ffc2d29a","taskId":"d122fc2c-17ae-47e5-8dd7-51f34e477948","dependsOnTaskId":"9bee8d91-db49-44a6-9157-bdb93a781365","type":"blocks"}}', '2026-12-29T04:23:00.891Z', '2026-12-29T04:23:00.891Z', 'local');
INSERT INTO "events" VALUES (20, '92d8f877-5ce7-42eb-a745-4c097b78e4a8', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'ownership.registered', 1, NULL, NULL, '{"ownership":{"id":"258351c7-cbf4-4e23-bb88-c32e26379eb7","projectId":"4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083","taskId":"9bee8d91-db49-44a6-9157-bdb93a781365","pathPattern":"src/**","ownershipType":"exclusive","createdAt":"2026-12-29T04:23:02.342Z"}}', '2026-12-29T04:23:02.348Z', '2026-12-29T04:23:02.348Z', 'local');
-- Added by hand: only a shared project has changes to send.
INSERT INTO "outbox" VALUES (1, 'c0a8012e-6f0e-4a53-9d1b-0f6f1f5f7a10', '92d8f877-5ce7-42eb-a745-4c097b78e4a8', '92d8f877-5ce7-42eb-a745-4c097b78e4a8', 'rejected', 2, 'STALE', '2026-12-29T04:30:00.000Z');
INSERT INTO "projects" VALUES ('4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'demo', '/work/demo', '/work/demo', 'main', 'local', NULL, 1, '2026-12-29T04:21:57.510Z', '2026-12-29T04:21:57.510Z');
INSERT INTO "task_dependencies" VALUES ('e12720af-cd16-46b2-a7f3-36b5ffc2d29a', 'd122fc2c-17ae-47e5-8dd7-51f34e477948', '9bee8d91-db49-44a6-9157-bdb93a781365', 'blocks');
INSERT INTO "tasks" VALUES ('9bee8d91-db49-44a6-9157-bdb93a781365', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'Add login', NULL, 'review', 0, '428ac9cc-1642-464e-8725-a56019e45164', NULL, NULL, 5, '2026-12-29T04:22:04.743Z', '2026-12-29T04:22:28.266Z');
INSERT INTO "tasks" VALUES ('d122fc2c-17ae-47e5-8dd7-51f34e477948', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'Add "profile" page; it''s é', NULL, 'backlog', 0, NULL, NULL, NULL, 1, '2026-12-29T04:22:07.374Z', '2026-12-29T04:22:07.374Z');
INSERT INTO "tasks" VALUES ('d17b6697-6bd9-4a9c-b129-31f68ee6e448', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'Write docs', NULL, 'claimed', 0, '4fbd4112-68a3-451b-bd1b-8626ce36acb6', NULL, NULL, 3, '2026-12-29T04:22:09.235Z', '2026-12-29T04:22:19.541Z');
INSERT INTO "workspaces" VALUES ('bf67889f-05e1-4d19-869d-90fd46f1153b', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', '9bee8d91-db49-44a6-9157-bdb93a781365', NULL, 'login', '/work/demo/.agentmesh/workspaces/login', 'agentmesh/login', '4a2a56717a16a1e79e2745731454ae7ba747fb12', 'active', 2, '2026-12-29T04:22:21.422Z', '2026-12-29T04:22:21.645Z');
INSERT INTO "workspaces" VALUES ('abd4baa1-d2c0-4810-9ca1-026d8f84d1dc', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'd17b6697-6bd9-4a9c-b129-31f68ee6e448', NULL, 'docs', '/work/demo/.agentmesh/workspaces/docs', 'agentmesh/docs', '4a2a56717a16a1e79e2745731454ae7ba747fb12', 'active', 2, '2026-12-29T04:22:23.679Z', '2026-12-29T04:22:23.930Z');
INSERT INTO "assignments" VALUES ('57d14dba-b3d2-41b8-a05c-e13206902b5e', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', '9bee8d91-db49-44a6-9157-bdb93a781365', '428ac9cc-1642-464e-8725-a56019e45164', 'active', '2026-12-29T04:22:17.781Z', '2026-12-29T04:52:25.985Z', NULL, 2);
INSERT INTO "assignments" VALUES ('1889f04d-8dea-4e1e-840b-0d16a38a24f2', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'd17b6697-6bd9-4a9c-b129-31f68ee6e448', '4fbd4112-68a3-451b-bd1b-8626ce36acb6', 'active', '2026-12-29T04:22:19.541Z', '2026-12-29T04:52:19.541Z', NULL, 1);
INSERT INTO "conflicts" VALUES ('a661ff6c-94dd-4679-981e-f1fd792359f1', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'merge_conflict:abd4baa1-d2c0-4810-9ca1-026d8f84d1dc:bf67889f-05e1-4d19-869d-90fd46f1153b', 'merge_conflict', 'high', '["9bee8d91-db49-44a6-9157-bdb93a781365","d17b6697-6bd9-4a9c-b129-31f68ee6e448"]', '["abd4baa1-d2c0-4810-9ca1-026d8f84d1dc","bf67889f-05e1-4d19-869d-90fd46f1153b"]', '["src/a.txt"]', 'Git reports conflicts merging workspaces docs and login', 'open', 1, '2026-12-29T04:22:30.975Z', NULL);
INSERT INTO "file_ownerships" VALUES ('258351c7-cbf4-4e23-bb88-c32e26379eb7', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', '9bee8d91-db49-44a6-9157-bdb93a781365', NULL, 'src/**', 'exclusive', '2026-12-29T04:23:02.342Z', NULL);
INSERT INTO "integrations" VALUES ('d26ce5fd-6e82-4bbf-af0c-28eceed8d71d', '4bdf57f4-3ed4-461f-b8e7-71b3b9a3c083', 'main', '4a2a56717a16a1e79e2745731454ae7ba747fb12', '[{"workspaceId":"bf67889f-05e1-4d19-869d-90fd46f1153b","branchName":"agentmesh/login","commit":"bada3fe723390ac810620dd1eb891f5cb2668048"}]', 'planned', '[]', '5e5ab149d39311038fb8c44a5290b7c6b2cae678', '[]', NULL, NULL, 1, '2026-12-29T04:22:33.154Z', '2026-12-29T04:22:33.154Z');
CREATE UNIQUE INDEX `agents_project_name_unique` ON `agents` (`project_id`,`name`);
CREATE UNIQUE INDEX `events_id_unique` ON `events` (`id`);
CREATE INDEX `events_project_sequence` ON `events` (`project_id`,`sequence`);
CREATE UNIQUE INDEX `outbox_id_unique` ON `outbox` (`id`);
CREATE UNIQUE INDEX `outbox_event_unique` ON `outbox` (`event_id`);
CREATE UNIQUE INDEX `outbox_idempotency_key_unique` ON `outbox` (`idempotency_key`);
CREATE INDEX `outbox_pending` ON `outbox` (`sequence`) WHERE status = 'pending';
CREATE UNIQUE INDEX `projects_repository_root_unique` ON `projects` (`repository_root`);
CREATE UNIQUE INDEX `task_dependencies_unique` ON `task_dependencies` (`task_id`,`depends_on_task_id`);
CREATE INDEX `task_dependencies_depends_on` ON `task_dependencies` (`depends_on_task_id`);
CREATE INDEX `tasks_project_status` ON `tasks` (`project_id`,`status`);
CREATE TRIGGER `events_no_update` BEFORE UPDATE ON `events` BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE TRIGGER `events_no_delete` BEFORE DELETE ON `events` BEGIN SELECT RAISE(ABORT, 'events are append-only'); END;
CREATE UNIQUE INDEX `workspaces_project_name_unique` ON `workspaces` (`project_id`,`name`);
CREATE UNIQUE INDEX `workspaces_path_unique` ON `workspaces` (`path`);
CREATE UNIQUE INDEX `assignments_one_active_per_task` ON `assignments` (`task_id`) WHERE status = 'active';
CREATE INDEX `assignments_task` ON `assignments` (`task_id`);
CREATE INDEX `assignments_project_status` ON `assignments` (`project_id`,`status`);
CREATE UNIQUE INDEX `conflicts_one_unresolved_per_key` ON `conflicts` (`project_id`,`key`) WHERE status <> 'resolved';
CREATE INDEX `conflicts_project_status` ON `conflicts` (`project_id`,`status`);
CREATE INDEX `file_ownerships_project` ON `file_ownerships` (`project_id`);
CREATE INDEX `file_ownerships_task` ON `file_ownerships` (`task_id`);
CREATE INDEX `integrations_project` ON `integrations` (`project_id`,`created_at`);
PRAGMA user_version = 5;
