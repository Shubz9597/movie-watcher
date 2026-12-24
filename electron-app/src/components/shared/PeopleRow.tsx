// A sideways row of people: the cast on a title page, name matches in Search.
// Tapping someone opens their films and shows.
import { memo, useRef, useState } from 'react';
import { UserRound } from 'lucide-react';
import { RailArrows } from './RailArrows';
import { FOCUS_RING_CLASS } from '../../lib/design-tokens';
import { loadPersonPage } from '../../lib/route-loaders';
import type { PersonCredit } from '../../lib/adapters/media';

export type PersonEntry = Pick<PersonCredit, 'id' | 'name' | 'photo'> & { note?: string };

export function PersonPhoto({ photo, className }: { photo?: string; className: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className={`flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-white/[0.07] ${className}`}>
      {photo && !failed ? (
        <img src={photo} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} className="h-full w-full object-cover object-[50%_20%]" />
      ) : (
        <UserRound className="h-2/5 w-2/5 text-white/40" strokeWidth={1.5} aria-hidden="true" />
      )}
    </span>
  );
}

export const PeopleRow = memo(function PeopleRow({ people, title, navigate }: {
  people: PersonEntry[];
  title: string;
  navigate: (path: string, params?: Record<string, string>) => void;
}) {
  const railRef = useRef<HTMLUListElement>(null);
  if (!people.length) return null;
  return (
    <section aria-label={title}>
      <h2 className="type-row-title mb-4 text-white">{title}</h2>
      <div className="relative">
        <ul ref={railRef} className="hide-scrollbar flex gap-3 overflow-x-auto pb-1 pt-1 sm:gap-4">
          {people.map((person) => (
            <li key={person.id} className="w-[92px] shrink-0 sm:w-[104px]">
              <button
                type="button"
                onClick={() => navigate('person', { id: String(person.id), name: person.name })}
                onPointerEnter={() => void loadPersonPage()}
                className={`group block w-full rounded-lg text-center ${FOCUS_RING_CLASS}`}
              >
                <PersonPhoto photo={person.photo} className="mx-auto h-20 w-20 transition group-hover:brightness-110 sm:h-24 sm:w-24" />
                <span className="mt-2 line-clamp-2 text-sm font-medium leading-snug text-white/90 group-hover:text-white">{person.name}</span>
                {person.note ? <span className="type-caption mt-0.5 line-clamp-2 text-white/60">{person.note}</span> : null}
              </button>
            </li>
          ))}
        </ul>
        <RailArrows railRef={railRef} label="people" contentKey={people.length} />
      </div>
    </section>
  );
});
