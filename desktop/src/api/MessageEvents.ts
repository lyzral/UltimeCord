/*
 * Ultime Cord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Channel, CloudUpload, CustomEmoji, Message } from "@endcord/discord-types";
import { Logger } from "@utils/Logger";
import { MessageStore } from "@webpack/common";
import type { Promisable } from "type-fest";

const MessageEventsLogger = new Logger("MessageEvents", "#e5c890");

export interface MessageObject {
    content: string,
    validNonShortcutEmojis: CustomEmoji[];
    invalidEmojis: any[];
    tts: boolean;
}

export interface MessageContentOptions {
    content?: string;
    channelId?: string;
    command?: unknown | null;
    isGif?: boolean;
    stickers?: string[];
    uploads?: CloudUpload[];
    alsoForwardToChannelId?: string;

    // If you end up using these, update their type
    scheduledTimestamp?: unknown;
    mediaMention?: unknown;
}

export interface SendMessageOptions extends MessageContentOptions {
    messageReference?: Message["messageReference"];
    allowedMentions?: {
        parse: string[];
        repliedUser: boolean;
    };
    location: string;
    stickerIds?: string[];
}

export interface SendMessageProps {
    hasStickers: boolean;
    hasAttachments: boolean;
    content: string;
    channel: Channel;
    type?: any;
    openWarningPopout: (props: any) => any;
}

export type MessageSendListener = (channelId: string, messageObj: MessageObject, options: SendMessageOptions, props: SendMessageProps) => Promisable<void | { cancel: boolean; }>;
export type MessageEditListener = (channelId: string, messageId: string, messageObj: MessageObject) => Promisable<void | { cancel: boolean; }>;

const sendListeners = new Set<MessageSendListener>();
const editListeners = new Set<MessageEditListener>();

/**
 * How long a single pre-send/pre-edit listener may run before it is given up on. A listener that hangs (e.g. a network
 * request that never resolves, or a popup that is never answered) would otherwise block the message forever, leaving it
 * stuck "sending" until the client is reloaded. When this fires, the listener is skipped and the message is sent/edited
 * as-is; it is generous enough that normal listeners, including slow-but-working ones, finish well within it.
 */
const LISTENER_TIMEOUT_MS = 10_000;

async function runWithTimeout<T>(run: () => Promisable<T>, onTimeout: string): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            Promise.resolve(run()),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error(onTimeout)), LISTENER_TIMEOUT_MS);
            }),
        ]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}

export async function _handlePreSend(channelId: string, messageObj: MessageObject, options: SendMessageOptions, props: SendMessageProps) {
    for (const listener of sendListeners) {
        try {
            const result = await runWithTimeout(() => listener(channelId, messageObj, options, props), "pre-send listener timed out and was skipped");
            if (result?.cancel) {
                return true;
            }
        } catch (e) {
            MessageEventsLogger.error("MessageSendHandler: Listener encountered an unknown error\n", e);
        }
    }
    return false;
}

export async function _handlePreEdit(channelId: string, messageId: string, messageObj: MessageObject) {
    for (const listener of editListeners) {
        try {
            const result = await runWithTimeout(() => listener(channelId, messageId, messageObj), "pre-edit listener timed out and was skipped");
            if (result?.cancel) {
                return true;
            }
        } catch (e) {
            MessageEventsLogger.error("MessageEditHandler: Listener encountered an unknown error\n", e);
        }
    }
    return false;
}

/**
 * Note: This event fires off before a message is sent, allowing you to edit the message.
 */
export function addMessagePreSendListener(listener: MessageSendListener) {
    sendListeners.add(listener);
    return listener;
}
/**
 * Note: This event fires off before a message's edit is applied, allowing you to further edit the message.
 */
export function addMessagePreEditListener(listener: MessageEditListener) {
    editListeners.add(listener);
    return listener;
}
export function removeMessagePreSendListener(listener: MessageSendListener) {
    return sendListeners.delete(listener);
}
export function removeMessagePreEditListener(listener: MessageEditListener) {
    return editListeners.delete(listener);
}


// Message clicks
export type MessageClickListener = (message: Message, channel: Channel, event: MouseEvent) => void;

const listeners = new Set<MessageClickListener>();

export function _handleClick(message: Message, channel: Channel, event: MouseEvent) {
    // message object may be outdated, so (try to) fetch latest one
    message = MessageStore.getMessage(channel.id, message.id) ?? message;
    for (const listener of listeners) {
        try {
            listener(message, channel, event);
        } catch (e) {
            MessageEventsLogger.error("MessageClickHandler: Listener encountered an unknown error\n", e);
        }
    }
}

export function addMessageClickListener(listener: MessageClickListener) {
    listeners.add(listener);
    return listener;
}

export function removeMessageClickListener(listener: MessageClickListener) {
    return listeners.delete(listener);
}
