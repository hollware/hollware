CREATE TRIGGER `entries_trash_generation`
AFTER UPDATE OF `deleted_at` ON `entries`
WHEN OLD.`deleted_at` IS NOT NEW.`deleted_at`
BEGIN
	UPDATE `changesets` SET `generation` = `generation` + 1 WHERE `site_id` = NEW.`site_id` AND `status` = 'open' AND `id` IN (SELECT `changeset_id` FROM `changeset_items` WHERE `site_id` = NEW.`site_id` AND `entry_id` = NEW.`id`);
END;
