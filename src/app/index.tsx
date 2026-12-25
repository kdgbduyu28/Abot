import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Platform, Pressable, ScrollView, Share, Text, TextInput, View } from 'react-native';
import { useKeepFocus } from '../components/focus';
import { Button, Card, Checkbox, Header, Heading, Notice, Page, Progress, s } from '../components/ui';
import { QR } from '../components/QR';
import { t } from '../i18n';
import { formatBytes, formatSpeed, percent } from '../lib/format';
import { copyText, endTransferNotice, filesFromDrop, guardUnload, isWeb, keepAwake, pickFiles, siteOrigin, transferNotice } from '../platform';
import { isValidPin } from '../protocol/pin';
import { announce } from '../store/announce';
import { useShared } from '../store/shared';
import { Sender, type PeerStatus, type SenderView } from '../transfer/sender';
import type { SourceFile } from '../transfer/types';
import { C } from '../theme';

/** Kept outside React so theme/language switches (which remount the tree) don't drop a live share. */
const holder: { sender: Sender | null } = { sender: null };

export default function SendScreen() {
  const [sender, setSender] = useState<Sender | null>(holder.sender);
  const use = (x: Sender | null) => {
    holder.sender = x;
    setSender(x);
  };
  useKeepFocus(sender ? 'sharing' : 'pick');
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }}>
      <Page>
        <Header />
        {sender ? <Sharing sender={sender} onDone={() => use(null)} /> : <Pick onStart={use} />}
      </Page>
    </ScrollView>
  );
}

function Pick({ onStart }: { onStart: (s: Sender) => void }) {
  const [files, setFiles] = useState<SourceFile[]>([]);
  const [pin, setPin] = useState('');
  const [usePin, setUsePin] = useState(false);
  const total = files.reduce((n, f) => n + f.size, 0);
  const pinOk = !usePin || isValidPin(pin);
  // Removing a file removes the button that was pressed.
  useKeepFocus(String(files.length), 'choose-files');

  // Files shared from another app (Android share sheet) join the list.
  const sharedCount = useShared((x) => x.pending.length);
  useEffect(() => {
    if (!sharedCount) return;
    const shared = useShared.getState().take();
    setFiles((f) => [...f, ...shared]);
  }, [sharedCount]);

  // Drag and drop anywhere on the page (web).
  useEffect(() => {
    if (!isWeb) return;
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      const dropped = filesFromDrop(e);
      if (dropped.length) setFiles((f) => [...f, ...dropped]);
    };
    document.addEventListener('dragover', over);
    document.addEventListener('drop', drop);
    return () => {
      document.removeEventListener('dragover', over);
      document.removeEventListener('drop', drop);
    };
  }, []);

  const start = () => {
    const sender = new Sender(files, usePin ? pin : null, siteOrigin());
    void sender.start();
    onStart(sender);
  };

  return (
    <>
      <View style={{ gap: 6, paddingVertical: 8 }}>
        <Heading big view>
          {t('Send files straight from your device.')}
        </Heading>
        <Text style={s.muted}>{t('Nothing is uploaded. Files go directly to the people you share the link with, and disappear when you close this page.')}</Text>
      </View>
      <Card>
        <Button id="choose-files" label={files.length ? t('Add more files') : t('Choose files')} kind={files.length ? 'secondary' : 'primary'} onPress={() => void pickFiles().then((f) => f.length && setFiles((x) => [...x, ...f]))} />
        {/* Platform, not isWeb: the static HTML is rendered without a window and must match. */}
        {Platform.OS === 'web' && !files.length && <Text style={[s.muted, { textAlign: 'center' }]}>{t('or drop files anywhere on this page')}</Text>}
        {files.map((f, i) => (
          <View key={`${f.name}-${i}`} style={s.fileRow}>
            <Text style={[s.body, { flex: 1 }]} numberOfLines={1}>
              {f.name}
            </Text>
            <Text style={s.muted}>{formatBytes(f.size)}</Text>
            <Pressable style={s.remove} accessibilityRole="button" accessibilityLabel={t('Remove {name}', { name: f.name })} onPress={() => setFiles((x) => x.filter((_, j) => j !== i))}>
              <Text style={[s.muted, { color: C.bad }]}>✕</Text>
            </Pressable>
          </View>
        ))}
        {files.length > 0 && <Text style={s.muted}>{t(files.length === 1 ? '1 file · {size}' : '{n} files · {size}', { n: files.length, size: formatBytes(total) })}</Text>}
      </Card>
      {files.length > 0 && (
        <Card>
          <Checkbox label={t('Ask for a PIN')} checked={usePin} onChange={setUsePin} />
          {usePin && (
            <>
              <TextInput style={s.input} value={pin} onChangeText={(v) => setPin(v.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad" placeholder="4–6" placeholderTextColor={C.muted} accessibilityLabel={t('PIN')} />
              <Text style={s.muted}>{t('Tell the PIN to the receiver separately, for example by voice.')}</Text>
            </>
          )}
          <Button label={t('Start sharing')} onPress={start} disabled={!pinOk} />
        </Card>
      )}
    </>
  );
}

const STATUS: Record<PeerStatus, string> = {
  connecting: 'Connecting…',
  pin: 'Entering PIN',
  ready: 'Ready',
  sending: 'Downloading',
  done: 'Done',
  reconnecting: 'Reconnecting…',
  gone: 'Left',
  locked: 'Blocked (wrong PIN)',
};

function Sharing({ sender, onDone }: { sender: Sender; onDone: () => void }) {
  const v: SenderView = useSyncExternalStore(sender.subscribe, sender.getSnapshot, sender.getSnapshot);
  const [copied, setCopied] = useState(false);
  const live = v.phase === 'starting' || v.phase === 'sharing';

  useEffect(() => {
    if (!live) return;
    const release = keepAwake();
    const unguard = guardUnload(() => sender.busy());
    return () => {
      release();
      unguard();
    };
  }, [live, sender]);

  useKeepFocus(live ? 'live' : 'stopped');

  // Say which receivers changed, not the whole list again.
  const told = useRef(new Map<string, PeerStatus>());
  const statuses = v.peers.map((p) => `${p.label}:${p.status}`).join();
  useEffect(() => {
    const changed = v.peers.filter((p) => told.current.get(p.clientId) !== p.status);
    for (const p of changed) told.current.set(p.clientId, p.status);
    if (changed.length) announce(changed.map((p) => `${t('Receiver {n}', { n: p.label })}: ${t(STATUS[p.status])}`).join('. '));
  }, [statuses]);
  const connected = v.signal === 'open';
  useEffect(() => {
    if (live) announce(connected ? t('Waiting for someone to open the link…') : t('Connecting to the link service…'));
    else announce(t('Sharing stopped'), true);
  }, [live, connected]);

  // Android: keep sharing alive with the screen off, with progress in the notification.
  const downloading = v.peers.filter((p) => p.status === 'sending' || p.status === 'reconnecting');
  const pct = downloading.length
    ? Math.floor(downloading.reduce((n, p) => n + percent(p.bytes, v.totalBytes), 0) / downloading.length)
    : -1;
  useEffect(() => {
    if (!live) {
      endTransferNotice();
      return;
    }
    transferNotice(
      t('Sharing {files}', { files: v.files.length === 1 ? v.files[0].name : t('{n} files', { n: v.files.length }) }),
      downloading.length
        ? t('{n} downloading · {p}%', { n: downloading.length, p: pct })
        : t('Waiting for someone to open the link…'),
      pct,
    );
  }, [live, downloading.length, pct, v.files]);
  useEffect(() => () => endTransferNotice(), []);

  const copy = async () => {
    if (!v.link) return;
    await copyText(v.link).catch(() => undefined);
    setCopied(true);
    announce(t('Copied'));
    setTimeout(() => setCopied(false), 2000);
  };
  const share = () => {
    if (!v.link) return;
    const nav = isWeb ? (navigator as Navigator & { share?: (d: ShareData) => Promise<void> }) : null;
    if (nav?.share) void nav.share({ title: 'Abot', url: v.link }).catch(() => undefined);
    else void Share.share({ message: v.link });
  };

  if (!live) {
    return (
      <Card>
        <Heading view>{t('Sharing stopped')}</Heading>
        <Text style={s.muted}>{v.stoppedReason === 'expired' ? t('Links last at most 24 hours.') : t('The link no longer works.')}</Text>
        <Button label={t('Send more files')} onPress={onDone} />
      </Card>
    );
  }

  return (
    <>
      <Notice tone="warn">{t('Keep this page open. Files send from this device, so closing it or locking your phone stops the transfer.')}</Notice>
      <Card style={{ alignItems: 'center' }}>
        {v.link ? <QR value={v.link} fg={C.text} bg={C.card} /> : null}
        <Text style={[s.mono, { textAlign: 'center' }]} selectable numberOfLines={2}>
          {v.link}
        </Text>
        <View style={s.row}>
          <Button label={copied ? t('Copied') : t('Copy link')} kind="secondary" onPress={() => void copy()} />
          <Button label={t('Share')} kind="secondary" onPress={share} />
        </View>
        {v.signal !== 'open' && <Text style={s.muted}>{t('Connecting to the link service…')}</Text>}
        {v.pin && <Text style={s.muted}>{t('Receivers need your PIN.')}</Text>}
      </Card>
      <Card>
        <Heading view>{t(v.files.length === 1 ? '1 file · {size}' : '{n} files · {size}', { n: v.files.length, size: formatBytes(v.totalBytes) })}</Heading>
        {v.peers.length === 0 && <Text style={s.muted}>{t('Waiting for someone to open the link…')}</Text>}
        {v.peers.map((p) => (
          <View key={p.clientId} style={{ gap: 6 }}>
            <View style={s.fileRow}>
              <Text style={s.body}>
                {t('Receiver {n}', { n: p.label })} — {t(STATUS[p.status])}
              </Text>
              {p.via && <Text style={s.muted}>{p.via === 'relay' ? t('Via relay') : t('Direct')}</Text>}
            </View>
            {(p.status === 'sending' || p.status === 'reconnecting' || p.status === 'done') && (
              <>
                <Progress label={t('Receiver {n}', { n: p.label })} value={percent(p.bytes, v.totalBytes)} />
                <Text style={s.muted}>
                  {percent(p.bytes, v.totalBytes)}% · {formatSpeed(p.speed)}
                </Text>
              </>
            )}
          </View>
        ))}
        {v.full && <Text style={s.muted}>{t('Up to 5 people can download at once. Others are waiting.')}</Text>}
      </Card>
      <Button
        label={t('Stop sharing')}
        kind="danger"
        onPress={() => {
          sender.stop();
          onDone();
        }}
      />
    </>
  );
}
