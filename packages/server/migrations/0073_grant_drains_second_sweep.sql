UPDATE `grant_drains` SET `cursor` = NULL, `updated_at` = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE `pass` = 1 AND `cursor` IS NOT NULL;
