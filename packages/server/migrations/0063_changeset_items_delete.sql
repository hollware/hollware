CREATE TRIGGER `changeset_items_generation_delete`
AFTER DELETE ON `changeset_items`
BEGIN
	UPDATE `changesets` SET `generation` = `generation` + 1 WHERE `id` = OLD.`changeset_id` AND `site_id` = OLD.`site_id`;
END;
