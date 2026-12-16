import { ArrowLeft } from 'lucide-react';
import mail from '../../assets/assistant/flo-contact.webp';
import searching from '../../assets/assistant/flo-auth-searching.webp';
import success from '../../assets/assistant/flo-auth-success.webp';
import thinking from '../../assets/assistant/flo-auth-thinking.webp';
import Wordmark from '../../components/storefront/Wordmark.jsx';
import Link from '../../components/ui/Link.jsx';
import AssistantAvatar from '../assistant/AssistantAvatar.jsx';

const mascot = { src: thinking, states: { mail, searching, success, thinking } };

export default function AuthReactionPanel({ reaction, backTo }) {
  return (
    <aside
      aria-label="Account recovery"
      className="flex min-w-0 flex-col bg-sf-sidebar px-5 pt-5 pb-4 [padding-top:max(1.25rem,env(safe-area-inset-top))] sm:px-8 lg:px-9 lg:py-9"
    >
      <div className="flex items-center gap-3.5">
        <Link
          to={backTo ?? '/'}
          aria-label={backTo ? 'Back to sign in' : 'Back to storefront'}
          className="inline-flex size-10 shrink-0 items-center justify-center rounded-full border border-forest/25 text-forest hover:bg-porcelain/60"
        >
          <ArrowLeft aria-hidden="true" className="size-5" />
        </Link>
        <Wordmark className="text-[1.4rem] leading-none lg:text-[1.75rem]" />
      </div>
      <div className="flex flex-1 items-center justify-center py-3 lg:py-7">
        <AssistantAvatar
          mascot={mascot}
          state={reaction}
          className="size-40! bg-transparent! sm:size-52! lg:size-[min(31vw,56svh,29rem)]!"
        />
      </div>
    </aside>
  );
}
