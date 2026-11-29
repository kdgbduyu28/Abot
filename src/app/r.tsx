import { useEffect, useState, useSyncExternalStore } from 'react';
import { router } from 'expo-router';
import { ScrollView, Text, TextInput, View } from 'react-native';
import { Button, Card, Header, Notice, Page, Progress, s } from '../components/ui';
import { t } from '../i18n';
import { formatBytes, formatEta, formatSpeed, percent } from '../lib/format';
import { chooseSaver, copyText, detectInApp, endTransferNotice, isAndroid, linkFragment, needsMemoryWarning, onLinkFragment, saveMode, transferNotice, userAgent, type InApp } from '../platform';
import { parseFragment } from '../protocol/link';
import { isValidPin } from '../protocol/pin';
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
            <Text style={s.h2}>{t('This link is incomplete')}</Text>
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

function Receiving({ receiver }: { receiver: Receiver }) {
  const v: ReceiverView = useSyncExternalStore(receiver.subscribe, receiver.getSnapshot, receiver.getSnapshot);
  const [pin, setPin] = useState('');
  const mode = saveMode(v.files.length);
  const active = v.phase === 'downloading' || v.phase === 'reconnecting';
  const pct = percent(v.bytes, v.total);
  const eta = formatEta(v.total - v.bytes, v.speed);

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
        <Text style={s.h2}>{t('Download ended')}</Text>
        <Text style={s.muted}>{t(PROBLEM[v.problem ?? 'stopped'])}</Text>
      </Card>
    );
  }

  if (v.phase === 'connecting' || v.phase === 'waiting') {
    return (
      <Card>
        <Text style={s.h2}>{v.phase === 'waiting' ? t('Waiting for the sender…') : t('Connecting to the sender…')}</Text>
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
        <Text style={s.h2}>{t('Enter the PIN')}</Text>
        <Text style={s.muted}>{t('The sender set a PIN for these files.')}</Text>
        <TextInput style={s.input} value={pin} onChangeText={(x) => setPin(x.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad" accessibilityLabel={t('PIN')} autoFocus />
        {v.pinWrong && <Notice tone="bad">{t('Wrong PIN. {n} tries left.', { n: v.pinTriesLeft ?? 0 })}</Notice>}
        <Button label={t('Continue')} disabled={!isValidPin(pin)} onPress={() => void receiver.submitPin(pin)} />
      </Card>
    );
  }

  const downloading = active;
  const failed = v.fileStates.some((x) => x === 'failed');

  return (
    <>
      <Card>
        <Text style={s.h2}>{v.phase === 'done' ? t('All files saved') : t('Ready to download from the sender')}</Text>
        {v.files.map((f) => (
          <View key={f.id} style={s.fileRow}>
            <Text style={[s.body, { flex: 1 }]} numberOfLines={1}>
              {f.name}
            </Text>
            <Text style={s.muted}>{formatBytes(f.size)}</Text>
            <Text style={[s.body, { width: 18, color: v.fileStates[f.id] === 'failed' ? C.bad : C.good }]}>{FILE_STATE[v.fileStates[f.id] ?? 'pending']}</Text>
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
          <Progress value={percent(v.bytes, v.total)} />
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
