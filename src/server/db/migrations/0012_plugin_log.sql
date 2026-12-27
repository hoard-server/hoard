CREATE TABLE `plugin_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`plugin_id` text NOT NULL,
	`at` text NOT NULL,
	`site` text NOT NULL,
	`job_id` text,
	`milliseconds` integer NOT NULL,
	`error` text,
	`said` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `plugin_log_plugin` ON `plugin_log` (`plugin_id`,`id`);