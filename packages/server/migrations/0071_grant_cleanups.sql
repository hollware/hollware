CREATE TABLE `grant_cleanups` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`user_id` text NOT NULL,
	`everywhere` integer NOT NULL,
	`cursor` text,
	`pass` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `grant_cleanups_order` ON `grant_cleanups` (`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `grant_cleanups_user` ON `grant_cleanups` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `grant_cleanups_id_site` ON `grant_cleanups` (`id`,`site_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `grant_cleanups_person` ON `grant_cleanups` (`site_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `grant_drains` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`name` text NOT NULL,
	`cursor` text,
	`pass` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `grant_drains_id_site` ON `grant_drains` (`id`,`site_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `grant_drains_name` ON `grant_drains` (`name`);