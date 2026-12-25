import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { router } from 'expo-router';
import { ScrollView, Text, TextInput, View } from 'react-native';
import { useKeepFocus } from '../components/focus';
import { Button, Card, Header, Heading, Notice, Page, Progress, s } from '../components/ui';
import { t } from '../i18n';
import { formatBytes, formatEta, formatSpeed, percent } from '../lib/format';
import { chooseSaver, copyText, detectInApp, endTransferNotice, isAndroid, linkFragment, needsMemoryWarning, onLinkFragment, saveMode, transferNotice, userAgent, type InApp } from '../platform';
import { parseFragment } from '../protocol/link';
import { isValidPin } from '../protocol/pin';
import { announce } from '../store/announce';
import { Receiver, type FileState, type ReceiverProblem, type ReceiverView } from '../transfer/receiver';
import { C } from '../theme';

const holder: { receiver: Receiver | null; hash: string | null } = { receiver: null, hash: null };

export default function ReceiveScreen() {
  const [receiver, setReceiver] = useState<Receiver | null>(holder.receiver);
  const [bad, setBad] = useState(false);
  const [inApp, setInApp] = useState<InApp>(null);

  useEffect(() => {
    setInApp(detectInApp(userAgent()));
    const join = (hash: string) => {
      if (holder.receiver && holder.hash === hash) return;
      const parts = parseFragment(hash);
      if (!parts) {
        setBad(true);
        announce(t('This link is incomplete'), true);
        return;
      }
      setBad(false);
      holder.receiver?.stop();
      const r = new Receiver(parts);
      holder.receiver = r;
      holder.hash = hash;
    // Dev-only handle for testing drops and resume from the console.
      if (__DEV__) (globalThis as unknown as { __abotReceiver?: Receiver }).__abotReceiver = r;
      void r.start();
      setReceiver(r);
    };
    void linkFragment().then(join);
    return onLinkFragment(join);
  }, []);

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }}>
      <Page>
        <Header />
        {inApp && <InAppBanner />}
        {bad ? (
          <Card>
            <Heading view>{t('This link is incomplete')}</Heading>
            <Text style={s.muted}>{t('Ask the sender to copy the whole link again, or scan their QR code.')}</Text>
            <Button label={t('Send files instead')} kind="secondary" onPress={() => router.replace('/')} />
          </Card>
        ) : receiver ? (
          <Receiving receiver={receiver} />
        ) : null}
      </Page>
    </ScrollView>
  );
}

function InAppBanner() {
  const [copied, setCopied] = useState(false);
  const android = isAndroid(userAgent());
  return (
    <Notice tone="warn">
      {android ? t('Downloads may not work in this app. Copy the link and open it in Chrome.') : t('Downloads may not work in this app. Tap ••• and choose Open in Safari, or copy the link.')}{' '}
      <Text
        accessibilityRole="button"
        style={{ textDecorationLine: 'underline' }}
        onPress={() => void copyText(window.location.href).then(() => setCopied(true))}
      >
        {copied ? t('Copied') : t('Copy link')}
      </Text>
    </Notice>
  );
}

const PROBLEM: Record<ReceiverProblem, string> = {
  'room-full': 'Five people are already downloading. Try again in a bit.',
  'pin-locked': 'Too many wrong PINs. Ask the sender for a new link.',
  'not-found': 'This link has ended or the sender never opened it.',
  'sender-left': 'The sender closed the page, so the files are gone.',
  expired: 'This link has expired (links last at most 24 hours).',
  stopped: 'The sender stopped sharing.',
  'save-failed': 'Saving failed. Check that your device has enough space, then try again.',
  unreachable: 'Can’t reach the sender. Their network may block direct connections; ask them to try Wi-Fi.',
};

const FILE_STATE: Record<FileState, string> = { pending: '', active: '…', done: '✓', failed: '✕' };
const FILE_STATE_LABEL: Record<FileState, string> = { pending: '', active: 'Downloading', done: 'Done', failed: 'Failed' };

/** What a screen reader hears as the download moves along; progress in steps of 25%. */
function spoken(v: ReceiverView, pct: number): { text: string; urgent: boolean } {
  const failed = v.fileStates.some((x) => x === 'failed');
  if (v.phase === 'ended') return { text: `${t('Download ended')}. ${t(PROBLEM[v.problem ?? 'stopped'])}`, urgent: true };
  if (v.phase === 'pin' && v.pinWrong) return { text: t('Wrong PIN. {n} tries left.', { n: v.pinTriesLeft ?? 0 }), urgent: true };
  if (v.phase === 'done' && failed) return { text: t('Some files didn’t arrive intact.'), urgent: true };
  if (v.phase === 'reconnecting') return { text: t('Connection dropped. Reconnecting and resuming…'), urgent: true };
  if (v.problem) return { text: t(PROBLEM[v.problem]), urgent: true };
  switch (v.phase) {
    case 'connecting':
      return { text: t('Connecting to the sender…'), urgent: false };
    case 'waiting':
      return { text: t('Waiting for the sender…'), urgent: false };
    case 'pin':
      return { text: t('Enter the PIN'), urgent: false };
    case 'ready':
      return { text: t('Ready to download from the sender'), urgent: false };
    case 'downloading':
      return { text: `${t('Downloading')} ${Math.floor(pct / 25) * 25}%`, urgent: false };
    case 'done':
      return { text: `${t('All files saved')}. ${t('Every file was checked and arrived intact.')}`, urgent: false };
  }
}

/** ✓, … or ✕ after a file name, with words for screen readers. */
function FileMark({ state }: { state: FileState }) {
  const named = state === 'pending' ? null : { accessibilityRole: 'image' as const, accessibilityLabel: t(FILE_STATE_LABEL[state]) };
  return (
    <Text {...named} style={[s.body, { width: 18, color: state === 'failed' ? C.bad : C.good }]}>
      {FILE_STATE[state]}
    </Text>
  );
}

function Receiving({ receiver }: { receiver: Receiver }) {
  const v: ReceiverView = useSyncExternalStore(receiver.subscribe, receiver.getSnapshot, receiver.getSnapshot);
  const [pin, setPin] = useState('');
  const mode = saveMode(v.files.length);
  const active = v.phase === 'downloading' || v.phase === 'reconnecting';
  const pct = percent(v.bytes, v.total);
  const eta = formatEta(v.total - v.bytes, v.speed);

  // A reconnect shows the same view, so it doesn't count as a change.
  useKeepFocus(v.phase === 'reconnecting' ? 'downloading' : v.phase);
  const { text, urgent } = spoken(v, pct);
  useEffect(() => announce(text, urgent), [text, urgent]);

  // After a wrong PIN, go back to the field to try again.
  const pinInput = useRef<TextInput>(null);
  useEffect(() => {
    if (v.pinWrong) pinInput.current?.focus();
  }, [v.pinWrong, v.pinTriesLeft]);
  const sendPin = () => {
    if (isValidPin(pin)) void receiver.submitPin(pin);
  };

  // Android: keep downloading with the screen off.
  useEffect(() => {
    if (!active) {
      endTransferNotice();
      return;
    }
    transferNotice(
      t('Receiving {n} files', { n: v.files.length }),
      v.phase === 'reconnecting' ? t('Reconnecting…') : eta ? `${pct}% · ${t('{eta} left', { eta })}` : `${pct}%`,
      pct,
    );
  }, [active, pct, eta, v.phase, v.files.length]);
  useEffect(() => () => endTransferNotice(), []);

  if (v.phase === 'ended') {
    return (
      <Card>
        <Heading view>{t('Download ended')}</Heading>
        <Text style={s.muted}>{t(PROBLEM[v.problem ?? 'stopped'])}</Text>
      </Card>
    );
  }

  if (v.phase === 'connecting' || v.phase === 'waiting') {
    return (
      <Card>
        <Heading view>{v.phase === 'waiting' ? t('Waiting for the sender…') : t('Connecting to the sender…')}</Heading>
        <Text style={s.muted}>
          {v.phase === 'waiting' ? t('The sender’s page is offline. It continues when they come back.') : t('This usually takes a few seconds.')}
        </Text>
        {v.problem && <Notice tone="bad">{t(PROBLEM[v.problem])}</Notice>}
      </Card>
    );
  }

  if (v.phase === 'pin') {
    return (
      <Card>
        <Heading view>{t('Enter the PIN')}</Heading>
        <Text style={s.muted}>{t('The sender set a PIN for these files.')}</Text>
        <TextInput ref={pinInput} onSubmitEditing={sendPin} style={s.input} value={pin} onChangeText={(x) => setPin(x.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad" accessibilityLabel={t('PIN')} autoFocus />
        {v.pinWrong && <Notice tone="bad">{t('Wrong PIN. {n} tries left.', { n: v.pinTriesLeft ?? 0 })}</Notice>}
        <Button label={t('Continue')} disabled={!isValidPin(pin)} onPress={sendPin} />
      </Card>
    );
  }

  const downloading = active;
  const failed = v.fileStates.some((x) => x === 'failed');

  return (
    <>
      <Card>
        <Heading view>
          {v.phase === 'done' ? (failed ? t('Download ended') : t('All files saved')) : downloading ? t('Downloading') : t('Ready to download from the sender')}
        </Heading>
        {v.files.map((f) => (
          <View key={f.id} style={s.fileRow}>
            <Text style={[s.body, { flex: 1 }]} numberOfLines={1}>
              {f.name}
            </Text>
            <Text style={s.muted}>{formatBytes(f.size)}</Text>
            <FileMark state={v.fileStates[f.id] ?? 'pending'} />
          </View>
        ))}
        <Text style={s.muted}>{t(v.files.length === 1 ? '1 file · {size}' : '{n} files · {size}', { n: v.files.length, size: formatBytes(v.total) })}</Text>
      </Card>

      {v.phase === 'ready' && (
        <Card>
          {needsMemoryWarning(mode, v.total) && (
            <Notice tone="warn">{t('This browser keeps the files in memory until they finish, so very large files may fail. Chrome or Edge on a computer saves straight to disk.')}</Notice>
          )}
          {mode === 'folder' && v.files.length > 1 && <Text style={s.muted}>{t('You’ll pick a folder to save the files in.')}</Text>}
          <Button
            label={v.files.length > 1 ? t('Download all') : t('Download')}
            onPress={() =>
              void chooseSaver(v.files).then((saver) => {
                if (saver) void receiver.download(saver);
              })
            }
          />
        </Card>
      )}

      {(downloading || v.phase === 'done') && (
        <Card>
          <Progress label={t('Download progress')} value={percent(v.bytes, v.total)} />
          <Text style={s.muted}>
            {percent(v.bytes, v.total)}% · {formatBytes(v.bytes)} / {formatBytes(v.total)}
            {downloading ? ` · ${formatSpeed(v.speed)}` : ''}
            {downloading && eta ? ` · ${t('{eta} left', { eta })}` : ''}
          </Text>
          {v.via && <Text style={s.muted}>{v.via === 'relay' ? t('Via relay (your network blocks direct connections)') : t('Direct connection')}</Text>}
          {v.phase === 'reconnecting' && <Notice tone="warn">{t('Connection dropped. Reconnecting and resuming…')}</Notice>}
          {downloading && <Text style={s.muted}>{t('Keep this page open until it finishes.')}</Text>}
          {v.problem && <Notice tone="bad">{t(PROBLEM[v.problem])}</Notice>}
          {v.phase === 'done' && failed && (
            <>
              <Notice tone="bad">{t('Some files didn’t arrive intact.')}</Notice>
              <Button label={t('Retry failed files')} onPress={() => void receiver.retryFailed()} />
            </>
          )}
          {v.phase === 'done' && !failed && <Notice>{t('Every file was checked and arrived intact.')}</Notice>}
        </Card>
      )}
    </>
  );
}
