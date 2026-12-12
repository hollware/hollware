CREATE TABLE `activation_receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`key` text NOT NULL,
	`changeset_id` text NOT NULL,
	`release_id` text NOT NULL,
	`replaced_drafts` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "activation_receipts_json" CHECK(json_valid("activation_receipts"."replaced_drafts"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `activation_receipts_id_site` ON `activation_receipts` (`id`,`site_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `activation_receipts_key` ON `activation_receipts` (`site_id`,`key`);--> statement-breakpoint
CREATE TRIGGER `activation_receipts_insert_fence`
BEFORE INSERT ON `activation_receipts`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
CREATE TRIGGER `activation_receipts_update_fence`
BEFORE UPDATE ON `activation_receipts`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
CREATE TRIGGER `activation_receipts_delete_fence`
BEFORE DELETE ON `activation_receipts`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
