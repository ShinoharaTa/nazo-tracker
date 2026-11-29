-- 出店（P7）の索引 3 つ（#168）。表は作り直さない・列は足さない。
-- booth_organization_idx: 団体ページの「出店」。booth_item_booth_idx: ブースの頒布物。
-- market_visit_user_edition_day_unique: 同じ日の来場の重複防止 + 本人の絞り込み（本番の market_visit は書き込み経路が無く空なので UNIQUE を足せる）。
CREATE INDEX `booth_organization_idx` ON `booth` (`organization_id`);--> statement-breakpoint
CREATE INDEX `booth_item_booth_idx` ON `booth_item` (`booth_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `market_visit_user_edition_day_unique` ON `market_visit` (`user_id`,`market_edition_id`,`visited_on`);