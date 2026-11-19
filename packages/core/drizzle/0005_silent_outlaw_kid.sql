CREATE TABLE `memory_items` (
	`id` text PRIMARY KEY NOT NULL,
	`content` text NOT NULL,
	`category` text NOT NULL,
	`source` text NOT NULL,
	`after_outside_content` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`removed_at` text
);
--> statement-breakpoint
ALTER TABLE `pending_actions` ADD `tainted` integer DEFAULT false NOT NULL;