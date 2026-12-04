/**
 * Which app this is, as the server is told: the platform, and the version.
 * The release builds set EXPO_PUBLIC_APP_VERSION (the version tagged, a PR's
 * number, the web's commit); otherwise it's app.json's. Analytics sends both
 * with every batch; messages ask for what's meant for this platform and
 * version (messages/messages.ts). A build whose version isn't one, like a
 * PR's or the web's commit, is sent only messages that name no version.
 */

import { Platform } from 'react-native';

import type { MessagePlatform } from '@sattle/core';

import appJson from '../app.json';

export const appPlatform: MessagePlatform = Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : 'web';

export const appVersion: string = process.env.EXPO_PUBLIC_APP_VERSION || appJson.expo.version;
