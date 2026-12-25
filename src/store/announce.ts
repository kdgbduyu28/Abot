import { create } from 'zustand';

type State = { text: string; urgent: boolean };

/** What the screen reader live region says (web only, see components/Announcer.tsx). */
export const useAnnouncement = create<State>()(() => ({ text: '', urgent: false }));

/** Read `text` aloud without moving focus. `urgent` interrupts; keep it for errors. */
export function announce(text: string, urgent = false): void {
  // A live region only speaks when its text changes, so make a repeat look different.
  const repeat = useAnnouncement.getState().text === text;
  useAnnouncement.setState({ text: repeat ? `${text}\u00a0` : text, urgent });
}
