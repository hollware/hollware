ALTER TABLE `sites` ADD `activation_seq` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE TRIGGER `entries_activation_seq_update`
AFTER UPDATE ON `entries`
WHEN (OLD.`published_rev` IS NOT NULL OR NEW.`published_rev` IS NOT NULL) AND (NEW.`published_rev` IS NOT OLD.`published_rev` OR NEW.`slug_path` IS NOT OLD.`slug_path` OR NEW.`position` IS NOT OLD.`position` OR NEW.`translation_group` IS NOT OLD.`translation_group`)
BEGIN
	UPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;
END;--> statement-breakpoint
CREATE TRIGGER `redirects_activation_seq_insert`
AFTER INSERT ON `redirects`
BEGIN
	UPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;
END;--> statement-breakpoint
CREATE TRIGGER `redirects_activation_seq_delete`
AFTER DELETE ON `redirects`
BEGIN
	UPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = OLD.`site_id`;
END;--> statement-breakpoint
CREATE TRIGGER `assets_activation_seq_insert`
AFTER INSERT ON `assets`
BEGIN
	UPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;
END;--> statement-breakpoint
CREATE TRIGGER `assets_activation_seq_update`
AFTER UPDATE ON `assets`
BEGIN
	UPDATE `sites` SET `activation_seq` = `activation_seq` + 1 WHERE `id` = NEW.`site_id`;
END;
