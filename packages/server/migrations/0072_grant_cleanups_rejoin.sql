CREATE TRIGGER `members_end_grant_cleanups` AFTER INSERT ON `members`
BEGIN
  DELETE FROM `grant_cleanups` WHERE `site_id` = NEW.`site_id` AND `user_id` = NEW.`user_id`;
END;
