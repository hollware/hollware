CREATE TABLE `admin_sign_outs` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`user_id` text NOT NULL,
	`closed_before` text NOT NULL,
	`cursor` text,
	`pass` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `admin_sign_outs_order` ON `admin_sign_outs` (`created_at`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `admin_sign_outs_id_site` ON `admin_sign_outs` (`id`,`site_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `admin_sign_outs_user` ON `admin_sign_outs` (`user_id`);--> statement-breakpoint
ALTER TABLE `users` ADD `admin_sign_ins_since` text;