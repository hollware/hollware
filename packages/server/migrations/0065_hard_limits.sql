CREATE TRIGGER `tokens_member_limit`
BEFORE INSERT ON `tokens`
WHEN NEW.`kind` = 'personal' AND (SELECT count(*) FROM `tokens` WHERE `site_id` = NEW.`site_id` AND `user_id` = NEW.`user_id` AND `kind` = 'personal' AND `revoked_at` IS NULL AND (`expires_at` IS NULL OR `expires_at` > NEW.`created_at`)) >= 50
BEGIN
	SELECT RAISE(ABORT, 'hollware: limit_reached tokens');
END;
--> statement-breakpoint
CREATE TRIGGER `members_agents_limit`
BEFORE INSERT ON `members`
WHEN (SELECT `kind` FROM `users` WHERE `id` = NEW.`user_id`) = 'agent' AND NOT EXISTS (SELECT 1 FROM `members` WHERE `site_id` = NEW.`site_id` AND `user_id` = NEW.`user_id`) AND (SELECT count(*) FROM `members` AS `m` JOIN `users` AS `u` ON `u`.`id` = `m`.`user_id` WHERE `m`.`site_id` = NEW.`site_id` AND `u`.`kind` = 'agent') >= 50
BEGIN
	SELECT RAISE(ABORT, 'hollware: limit_reached agents');
END;
