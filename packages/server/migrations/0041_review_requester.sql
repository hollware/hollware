ALTER TABLE `reviews` ADD `requested_by_name` text;--> statement-breakpoint
UPDATE `reviews` SET `requested_by_name` = (SELECT `name` FROM `users` WHERE `users`.`id` = `reviews`.`requested_by`);--> statement-breakpoint
DROP TRIGGER `reviews_requested_event`;--> statement-breakpoint
DROP TRIGGER `reviews_decided_event`;--> statement-breakpoint
CREATE TRIGGER `reviews_requested_event`
AFTER INSERT ON `reviews`
WHEN NEW.`status` = 'pending'
BEGIN
	INSERT INTO `outbox` (`id`, `site_id`, `kind`, `entry_id`, `payload`, `sent_at`, `created_at`, `updated_at`)
	SELECT 'evt_' || upper(hex(randomblob(13))), NEW.`site_id`, 'review.requested', NEW.`entry_id`,
		json_object(
			'id', NULL,
			'kind', 'review.requested',
			'site', NEW.`site_id`,
			'at', NEW.`updated_at`,
			'cacheTags', json('[]'),
			'review', json_object(
				'id', NEW.`id`,
				'status', NEW.`status`,
				'requestedBy', NEW.`requested_by_name`,
				'note', NEW.`note`
			),
			'entry', json_object(
				'id', `entries`.`id`,
				'collection', `entries`.`collection`,
				'locale', `entries`.`locale`,
				'slug', `entries`.`slug`,
				'translationGroup', `entries`.`translation_group`
			),
			'adminPath', '/admin/reviews?review=' || NEW.`id`
		),
		NULL, NEW.`updated_at`, NEW.`updated_at`
	FROM `entries`
	WHERE `entries`.`id` = NEW.`entry_id` AND `entries`.`site_id` = NEW.`site_id`;
	UPDATE `outbox` SET `payload` = json_set(`payload`, '$.id', `id`) WHERE `rowid` = last_insert_rowid();
END;
--> statement-breakpoint
CREATE TRIGGER `reviews_decided_event`
AFTER UPDATE OF `status` ON `reviews`
WHEN OLD.`status` = 'pending' AND NEW.`status` <> 'pending'
BEGIN
	INSERT INTO `outbox` (`id`, `site_id`, `kind`, `entry_id`, `payload`, `sent_at`, `created_at`, `updated_at`)
	SELECT 'evt_' || upper(hex(randomblob(13))), NEW.`site_id`, 'review.decided', NEW.`entry_id`,
		json_object(
			'id', NULL,
			'kind', 'review.decided',
			'site', NEW.`site_id`,
			'at', NEW.`updated_at`,
			'cacheTags', json('[]'),
			'review', json_object(
				'id', NEW.`id`,
				'status', NEW.`status`,
				'requestedBy', NEW.`requested_by_name`,
				'note', NEW.`note`
			),
			'entry', json_object(
				'id', `entries`.`id`,
				'collection', `entries`.`collection`,
				'locale', `entries`.`locale`,
				'slug', `entries`.`slug`,
				'translationGroup', `entries`.`translation_group`
			),
			'items', json((SELECT coalesce(json_group_array(json_object('entryId', `item`.`entry_id`, 'action', `item`.`action`)), '[]')
				FROM (SELECT `entry_id`, `action` FROM `review_items` WHERE `site_id` = NEW.`site_id` AND `review_id` = NEW.`id` ORDER BY `rowid`) AS `item`)),
			'adminPath', '/admin/reviews?review=' || NEW.`id`
		),
		NULL, NEW.`updated_at`, NEW.`updated_at`
	FROM `entries`
	WHERE `entries`.`id` = NEW.`entry_id` AND `entries`.`site_id` = NEW.`site_id`;
	UPDATE `outbox` SET `payload` = json_set(`payload`, '$.id', `id`) WHERE `rowid` = last_insert_rowid();
END;
