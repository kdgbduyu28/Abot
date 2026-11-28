/**
 * Native startup: install WebRTC globals (RTCPeerConnection etc.) and a secure
 * crypto.getRandomValues before any engine code runs. Imported first by the
 * root layout; the web build gets setup.web.ts, which does nothing.
 */
import * as ExpoCrypto from 'expo-crypto';
import { registerGlobals } from 'react-native-webrtc';

registerGlobals();

const g = globalThis as unknown as { crypto?: { getRandomValues?: <T extends ArrayBufferView>(a: T) => T } };
g.crypto ??= {};
g.crypto.getRandomValues ??= <T extends ArrayBufferView>(a: T) => ExpoCrypto.getRandomValues(a as never) as T;
