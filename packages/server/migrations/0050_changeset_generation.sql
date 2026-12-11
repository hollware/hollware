ALTER TABLE `changesets` ADD `generation` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE TRIGGER `changeset_items_generation_insert`
AFTER INSERT ON `changeset_items`
BEGIN
	UPDATE `changesets` SET `generation` = `generation` + 1 WHERE `id` = NEW.`changeset_id` AND `site_id` = NEW.`site_id`;
END;--> statement-breakpoint
CREATE TRIGGER `changeset_items_generation_update`
AFTER UPDATE ON `changeset_items`
BEGIN
	UPDATE `changesets` SET `generation` = `generation` + 1 WHERE `id` = NEW.`changeset_id` AND `site_id` = NEW.`site_id`;
END;
