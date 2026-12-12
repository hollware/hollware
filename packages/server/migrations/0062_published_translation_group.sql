ALTER TABLE `entries` ADD `published_translation_group` text;--> statement-breakpoint
CREATE INDEX `entries_published_translation` ON `entries` (`site_id`,`collection`,`published_translation_group`,`locale`) WHERE "entries"."status" = 'published';--> statement-breakpoint
ALTER TABLE `revisions` ADD `translation_group` text;--> statement-breakpoint
UPDATE `revisions` SET `translation_group` = (SELECT `translation_group` FROM `entries` WHERE `entries`.`id` = `revisions`.`entry_id` AND `entries`.`site_id` = `revisions`.`site_id`) WHERE `site_id` IN (SELECT `id` FROM `sites` WHERE `store` = 'd1');--> statement-breakpoint
UPDATE `entries` SET `published_translation_group` = `translation_group` WHERE `published_rev` IS NOT NULL AND `site_id` IN (SELECT `id` FROM `sites` WHERE `store` = 'd1');--> statement-breakpoint
DROP TRIGGER `entries_production_change`;--> statement-breakpoint
CREATE TRIGGER `entries_production_change`
AFTER UPDATE ON `entries`
WHEN (OLD.`published_rev` IS NOT NULL OR NEW.`published_rev` IS NOT NULL) AND (NEW.`published_rev` IS NOT OLD.`published_rev` OR NEW.`slug_path` IS NOT OLD.`slug_path` OR NEW.`position` IS NOT OLD.`position`)
BEGIN
	UPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;
	INSERT INTO `production_changes` (`id`, `site_id`, `seq`, `subject`, `subject_id`, `entry_id`, `before`, `after`, `created_at`, `updated_at`)
	SELECT 'pch_' || upper(hex(randomblob(13))), NEW.`site_id`, `activation_seq`, 'entry', NEW.`id`, NEW.`id`, json_object('status', OLD.`status`, 'publishedRev', OLD.`published_rev`, 'publishedAt', OLD.`published_at`, 'publishedSortKey', OLD.`published_sort_key`, 'slug', OLD.`slug`, 'slugPath', OLD.`slug_path`, 'parentId', OLD.`parent_id`, 'position', OLD.`position`), json_object('status', NEW.`status`, 'publishedRev', NEW.`published_rev`, 'publishedAt', NEW.`published_at`, 'publishedSortKey', NEW.`published_sort_key`, 'slug', NEW.`slug`, 'slugPath', NEW.`slug_path`, 'parentId', NEW.`parent_id`, 'position', NEW.`position`), NEW.`updated_at`, NEW.`updated_at`
	FROM `sites` WHERE `id` = NEW.`site_id`;
END;--> statement-breakpoint
CREATE TRIGGER `entries_published_translation`
AFTER UPDATE OF `published_rev` ON `entries`
BEGIN
	UPDATE `entries` SET `published_translation_group` = (SELECT `translation_group` FROM `revisions` WHERE `id` = NEW.`published_rev` AND `site_id` = NEW.`site_id`) WHERE `id` = NEW.`id` AND `site_id` = NEW.`site_id`;
END;
