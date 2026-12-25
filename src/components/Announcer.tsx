import { Platform, Text } from 'react-native';
import { useAnnouncement } from '../store/announce';

const hidden = { position: 'absolute' as const, width: 1, height: 1, overflow: 'hidden' as const };

/**
 * Visually hidden live regions (`status` is polite, `alert` interrupts). Mounted once in the root layout and never remounted:
 * screen readers skip text that arrives together with its region.
 */
export function Announcer() {
  const { text, urgent } = useAnnouncement();
  if (Platform.OS !== 'web') return null;
  return (
    <>
      <Text role="status" testID="announcer" style={hidden}>
        {urgent ? '' : text}
      </Text>
      <Text role="alert" testID="announcer-urgent" style={hidden}>
        {urgent ? text : ''}
      </Text>
    </>
  );
}
