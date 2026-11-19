CREATE TABLE `pending_actions` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text,
	`task_run_id` text,
	`task_name` text NOT NULL,
	`tool` text NOT NULL,
	`input` text NOT NULL,
	`title` text NOT NULL,
	`fields` text NOT NULL,
	`risk` integer NOT NULL,
	`reasons` text NOT NULL,
	`second_opinion` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`detail` text,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`resolved_at` text
);
--> statement-breakpoint
CREATE TABLE `scheduled_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`prompt` text NOT NULL,
	`schedule` text NOT NULL,
	`capabilities` text NOT NULL,
	`tier` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`last_run_at` text,
	`next_run_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text
);
--> statement-breakpoint
CREATE TABLE `sent_notices` (
	`key` text PRIMARY KEY NOT NULL,
	`sent_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `task_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`task_name` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`status` text NOT NULL,
	`output` text DEFAULT '' NOT NULL,
	`tool_calls` text DEFAULT '[]' NOT NULL,
	`model` text,
	`effort` text
);
--> statement-breakpoint
ALTER TABLE `reminders` ADD `last_fired_at` text;