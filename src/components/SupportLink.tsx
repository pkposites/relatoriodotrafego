import { SUPPORT_CONTACT, SUPPORT_URL } from '../config/env';

/** Official business contact. Do not place order IDs or personal data in this URL. */
export function SupportLink() {
  return <a href={SUPPORT_URL} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
    className="font-semibold text-brand hover:underline">{SUPPORT_CONTACT}</a>;
}
