/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * AccountSwitcher: like Discord PC's "Switch Accounts" panel. Keeps a list of your accounts (added by token, or by
 * email + password which logs in and keeps only the resulting token) and switches between them without logging out,
 * by handing the chosen token to Discord and reloading.
 *
 * Only the token is ever stored, never your password. Tokens are kept locally on the phone, in this plugin's own
 * storage; treat the phone like you would a logged-in Discord.
 */

import { t, tx } from "@core/i18n";
import { createMMKVBackend, createStorage, useProxy, wrapSync } from "@core/endcord/storage";
import { findAssetId } from "@lib/api/assets";
import { BundleUpdaterManager } from "@lib/api/native/modules";
import { dismissAlert, openAlert } from "@lib/ui/alerts";
import { showToast } from "@lib/ui/toasts";
import { findByProps } from "@metro";
import { AlertActionButton, AlertModal, Button, Stack, TextInput } from "@metro/common/components";
import { useState } from "react";
import { Image } from "react-native";

import { definePlugin } from "../api";
import { getStore } from "../common";
import { copy, describeError, toastError } from "../hooks";
import { avatarUrl } from "../shared/lookup";
import { choose, prompt } from "../ui/dialogs";
import LogList from "../ui/LogList";

// ---------------------------------------------------------------------------------------------------------------------
// Stored accounts
// ---------------------------------------------------------------------------------------------------------------------

interface Account {
    /** Discord user ID, filled in when the token checks out */
    id?: string;
    /** A name to show: the account's username, or one the user typed */
    label: string;
    /** The login token; the only secret kept */
    token: string;
    /** Avatar hash, kept so the account's real profile picture can be shown */
    avatar?: string;
    /** Legacy discriminator, used to pick the right default avatar when there's no custom one */
    discriminator?: string;
}

const accounts = wrapSync(createStorage<{ items: Account[]; }>(createMMKVBackend("ENDCORD_ACCOUNT_SWITCHER", { items: [] })));
const accountList = (): Account[] => Array.isArray(accounts.items) ? accounts.items : [];
const setAccounts = (items: Account[]) => { accounts.items = items; };

// ---------------------------------------------------------------------------------------------------------------------
// Discord's token, and the REST endpoints login uses
// ---------------------------------------------------------------------------------------------------------------------

const API = "https://discord.com/api/v9";

/** Discord's module that holds the session token; the property names it exposes vary between app versions */
function tokenModule(): any {
    return findByProps("getToken", "setToken", "hideToken")
        ?? findByProps("getToken", "setToken")
        ?? findByProps("setToken", "hideToken")
        ?? findByProps("getToken");
}

/** The token of the account currently signed in, if the module can be found */
function currentToken(): string | undefined {
    try {
        return tokenModule()?.getToken?.() ?? undefined;
    } catch {
        return undefined;
    }
}

/** Hands a token to Discord and reloads so it signs in with it. Throws when the token module can't be found. */
function switchToToken(token: string) {
    const module = tokenModule();
    if (typeof module?.setToken !== "function") {
        throw new Error(t("Couldn't find Discord's login on this version — tell us so we can fix it"));
    }
    module.setToken(token);
    // The reloaded app signs in with the token that was just set
    setTimeout(() => BundleUpdaterManager.reload(), 300);
}

/** Looks the token's account up, both to show its name and to check the token works. Uses the token directly, not the current session. */
async function fetchAccount(token: string): Promise<{ id: string; label: string; avatar?: string; discriminator?: string; }> {
    const res = await fetch(`${API}/users/@me`, { headers: { authorization: token } });
    if (res.status === 401) throw new Error(t("That token isn't valid"));
    if (!res.ok) throw new Error(t("Discord answered {status}", { status: res.status }));
    const user: any = await res.json();
    const label = user.global_name || (user.discriminator && user.discriminator !== "0" ? `${user.username}#${user.discriminator}` : user.username) || user.id;
    return { id: user.id, label, avatar: user.avatar ?? undefined, discriminator: user.discriminator ?? undefined };
}

function saveAccount(account: Account) {
    const others = accountList().filter(a => !(a.id && account.id ? a.id === account.id : a.token === account.token));
    setAccounts([...others, account]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Adding an account
// ---------------------------------------------------------------------------------------------------------------------

async function addByToken(token: string) {
    const trimmed = token.trim();
    if (!trimmed) throw new Error(t("Paste a token first"));
    const { id, label, avatar, discriminator } = await fetchAccount(trimmed);
    saveAccount({ id, label, token: trimmed, avatar, discriminator });
    showToast(t("Added {name}", { name: label }), findAssetId("CheckmarkLargeIcon"));
}

/**
 * Logs in with an email and a password, the same request the app's own login screen makes, and keeps only the token.
 * Discord may answer with a two-factor step (handled here) or a captcha (which can't be solved from here — add the
 * account by token instead).
 */
async function loginWithPassword(email: string, password: string): Promise<string> {
    const res = await fetch(`${API}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ login: email.trim(), password, undelete: false }),
    });
    const body: any = await res.json().catch(() => ({}));

    if (body.token) return body.token;
    if (body.ticket && (body.mfa || body.totp || body.sms)) return await resolveMfa(body.ticket, !!body.totp, !!body.sms);
    if (body.captcha_key) throw new Error(t("Discord wants a captcha for this login — add this account by token instead"));
    if (body.code === 50035 || body.errors) throw new Error(t("Wrong email or password"));
    throw new Error(body.message || t("Login failed"));
}

/** Asks for the 6-digit app code (or the SMS code) and finishes the two-factor login */
function resolveMfa(ticket: string, totp: boolean, sms: boolean): Promise<string> {
    return new Promise((resolve, reject) => {
        prompt({
            title: t("Two-factor code"),
            description: totp ? t("Enter the code from your authenticator app") : t("Enter the code sent by SMS"),
            placeholder: "000000",
            keyboardType: "numeric",
            confirm: t("Verify"),
            onSubmit: async code => {
                const res = await fetch(`${API}/auth/mfa/${sms && !totp ? "sms" : "totp"}`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ code: code.trim(), ticket }),
                });
                const body: any = await res.json().catch(() => ({}));
                if (body.token) return resolve(body.token);
                throw new Error(body.message || t("That code didn't work"));
            },
        });
        // If the user closes the code dialog without submitting, the add is simply abandoned; nothing to clean up.
        void reject;
    });
}

function LoginAlert({ id }: { id: string; }) {
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    const submit = () => {
        setBusy(true);
        setError("");
        loginWithPassword(email, password)
            .then(async token => {
                await addByToken(token);
                dismissAlert(id);
            })
            .catch((e: unknown) => setError(describeError(e)))
            .finally(() => setBusy(false));
    };

    return <AlertModal
        title={t("Add by email")}
        content={t("Logs in and keeps only the token — your password is never saved.")}
        extraContent={<Stack spacing={8}>
            <TextInput
                autoFocus={true}
                isClearable={true}
                placeholder={t("Email or phone")}
                keyboardType="email-address"
                value={email}
                onChange={(v: string) => { setEmail(v); if (error) setError(""); }}
            />
            <TextInput
                secureTextEntry={true}
                placeholder={t("Password")}
                value={password}
                onChange={(v: string) => { setPassword(v); if (error) setError(""); }}
                state={error ? "error" : undefined}
                errorMessage={error || undefined}
            />
        </Stack>}
        actions={<Stack>
            <Button loading={busy} text={t("Log in")} variant="primary" disabled={!email.trim() || !password} onPress={submit} />
            <AlertActionButton disabled={busy} text={t("Cancel")} variant="secondary" />
        </Stack>}
    />;
}

// ---------------------------------------------------------------------------------------------------------------------
// The settings page
// ---------------------------------------------------------------------------------------------------------------------

function confirmSwitch(account: Account) {
    const id = "endcord-account-switch";
    openAlert(id, <AlertModal
        title={t("Switch account?")}
        content={t("Discord will reload and sign in as {name}.", { name: account.label })}
        actions={<Stack>
            <Button
                text={t("Switch")}
                variant="primary"
                onPress={() => {
                    try {
                        switchToToken(account.token);
                        dismissAlert(id);
                    } catch (e) {
                        dismissAlert(id);
                        toastError(e);
                    }
                }}
            />
            <AlertActionButton text={t("Cancel")} variant="secondary" />
        </Stack>}
    />);
}

function AccountSwitcherPage() {
    useProxy(accounts);
    const list = accountList();
    const myId = getStore("UserStore")?.getCurrentUser?.()?.id;
    const alreadySaved = (token?: string) => !!token && list.some(a => a.token === token);

    const saveCurrent = () => {
        const token = currentToken();
        if (!token) return void toastError(new Error(t("Couldn't read the current account's token on this version")));
        if (alreadySaved(token)) return void showToast(t("This account is already saved"), findAssetId("CheckmarkLargeIcon"));
        addByToken(token).catch(toastError);
    };

    const onAddToken = () => prompt({
        title: t("Add by token"),
        description: t("Paste the account's login token"),
        placeholder: "token",
        multiline: true,
        onSubmit: addByToken,
    });

    const onAddLogin = () => {
        const id = "endcord-account-login";
        openAlert(id, <LoginAlert id={id} />);
    };

    return <Stack spacing={8}>
        <LogList
            title={t("Accounts")}
            empty={t("Add an account to switch to it later without logging out")}
            entries={list.map((a, i) => ({
                key: a.id ?? String(i),
                label: a.label,
                subLabel: a.id === myId ? t("Current account") : a.id ? `ID ${a.id}` : undefined,
                iconNode: <Image
                    source={{ uri: avatarUrl({ id: a.id, avatar: a.avatar, discriminator: a.discriminator }, 64) }}
                    style={{ width: 40, height: 40, borderRadius: 20, borderWidth: a.id === myId ? 2 : 0, borderColor: "#23a55a" }}
                />,
                onPress: () => choose(a.label, [
                    { label: t("Switch to this account"), value: "switch", icon: "PersonIcon" },
                    { label: t("Rename"), value: "rename", icon: "PencilIcon" },
                    { label: t("Copy token"), value: "copy", icon: "CopyIcon" },
                    { label: t("Remove"), value: "remove", icon: "TrashIcon", danger: true },
                ], action => {
                    if (action === "switch") {
                        if (a.id && a.id === myId) return void showToast(t("You're already on this account"), findAssetId("CheckmarkLargeIcon"));
                        confirmSwitch(a);
                    } else if (action === "rename") {
                        prompt({
                            title: t("Rename"),
                            initial: a.label,
                            onSubmit: name => setAccounts(accountList().map((x, j) => j === i ? { ...x, label: name.trim() || x.label } : x)),
                        });
                    } else if (action === "copy") {
                        copy(a.token, t("Token copied"));
                    } else if (action === "remove") {
                        setAccounts(accountList().filter((_, j) => j !== i));
                    }
                }),
            }))}
        />
        <Button text={t("Save current account")} variant="secondary" icon={findAssetId("DownloadIcon")} onPress={saveCurrent} />
        <Button text={t("Add by token")} variant="secondary" icon={findAssetId("PlusSmallIcon")} onPress={onAddToken} />
        <Button text={t("Add by email + password")} variant="secondary" icon={findAssetId("PlusSmallIcon")} onPress={onAddLogin} />
    </Stack>;
}

export default definePlugin({
    id: "endcord.account-switcher",
    name: "AccountSwitcher",
    description: tx("Switch between your accounts without logging out, like on Discord PC"),
    icon: "PersonIcon",
    tags: ["Utility", "Privacy"],
    SettingsComponent: AccountSwitcherPage,
    start() { },
});
