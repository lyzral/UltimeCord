/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { ApplicationCommand } from "@lib/api/commands/types";
import { settings } from "@lib/api/settings";
import { showToast } from "@lib/ui/toasts";

export default () => <ApplicationCommand>{
    name: "hideendcord",
    description: t("Show or hide Ultime Cord's entries in Discord's settings"),
    options: [],
    execute() {
        settings.hideEndcord = !settings.hideEndcord;
        showToast(
            settings.hideEndcord ? t("Ultime Cord is hidden from settings") : t("Ultime Cord is shown in settings again"),
            findAssetId(settings.hideEndcord ? "EyeSlashIcon" : "EyeIcon"),
        );
    },
};
