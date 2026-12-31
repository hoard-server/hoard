CREATE TABLE `oidc` (
	`id` integer PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`issuer` text NOT NULL,
	`client_id` text NOT NULL,
	`client_secret` blob,
	`button_text` text NOT NULL,
	`only_oidc` integer DEFAULT false NOT NULL,
	`worked` integer DEFAULT false NOT NULL,
	CONSTRAINT "oidc_single_row" CHECK("oidc"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE `admins` ADD `display_name` text;--> statement-breakpoint
ALTER TABLE `admins` ADD `email` text;--> statement-breakpoint
ALTER TABLE `admins` ADD `avatar` blob;--> statement-breakpoint
ALTER TABLE `admins` ADD `avatar_tag` text;--> statement-breakpoint
ALTER TABLE `admins` ADD `oidc_issuer` text;--> statement-breakpoint
ALTER TABLE `admins` ADD `oidc_subject` text;--> statement-breakpoint
ALTER TABLE `admins` ADD `oidc_client_id` text;--> statement-breakpoint
ALTER TABLE `admins` ADD `oidc_label` text;--> statement-breakpoint
ALTER TABLE `admins` ADD `oidc_linked_at` text;--> statement-breakpoint
CREATE UNIQUE INDEX `admins_oidc` ON `admins` (`oidc_issuer`,`oidc_subject`);