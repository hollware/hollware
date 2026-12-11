CREATE TABLE `changeset_items` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`changeset_id` text NOT NULL,
	`entry_id` text NOT NULL,
	`revision_id` text,
	`version` integer NOT NULL,
	`slug` text,
	`slug_path` text,
	`parent_id` text,
	`unpublish` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`changeset_id`,`site_id`) REFERENCES `changesets`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`entry_id`,`site_id`) REFERENCES `entries`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`revision_id`,`site_id`) REFERENCES `revisions`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`parent_id`,`site_id`) REFERENCES `entries`(`id`,`site_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "changeset_items_version" CHECK("changeset_items"."version" >= 1),
	CONSTRAINT "changeset_items_move" CHECK(("changeset_items"."slug" is null) = ("changeset_items"."slug_path" is null) and ("changeset_items"."parent_id" is null or "changeset_items"."slug_path" is not null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `changeset_items_id_site` ON `changeset_items` (`id`,`site_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `changeset_items_entry` ON `changeset_items` (`site_id`,`changeset_id`,`entry_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `entries_changeset_slug` ON `entries` (`site_id`,`changeset_id`,`collection`,`locale`,`slug`) WHERE "entries"."changeset_id" IS NOT NULL;--> statement-breakpoint
CREATE TRIGGER `changeset_items_insert_fence`
BEFORE INSERT ON `changeset_items`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
CREATE TRIGGER `changeset_items_update_fence`
BEFORE UPDATE ON `changeset_items`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = NEW.`site_id` AND `store` <> 'd1')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;--> statement-breakpoint
CREATE TRIGGER `changeset_items_delete_fence`
BEFORE DELETE ON `changeset_items`
WHEN EXISTS (SELECT 1 FROM `sites` WHERE `id` = OLD.`site_id` AND `store` = 'moving')
BEGIN
	SELECT RAISE(ABORT, 'hollware: the site keeps its content in its SiteStore, not in D1');
END;
