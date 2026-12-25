// People found in Search: rows that line up with the titles around them.
import { ChevronRight } from 'lucide-react';
import { PersonPhoto } from './PeopleRow';
import { FOCUS_RING_CLASS } from '../../lib/design-tokens';
import { personRole } from '../../lib/search-label';
import type { Person } from '../../lib/services/catalog-bff';

export function PeopleResults({ people, navigate }: {
  people: Person[];
  navigate: (path: string, params?: Record<string, string>) => void;
}) {
  return (
    <section className="search-people" aria-label="People">
      <h2 className="text-lg font-semibold text-white">People</h2>
      <ul>
        {people.map((person) => (
          <li key={person.id}>
            <button
              type="button"
              onClick={() => navigate('person', { id: String(person.id), name: person.name })}
              className={`search-person group rounded-lg text-left ${FOCUS_RING_CLASS}`}
            >
              <PersonPhoto photo={person.photo} className="search-person-photo" />
              <span className="min-w-0 flex-1">
                <span className="search-person-name block truncate text-white/90 group-hover:text-white">{person.name}</span>
                <span className="search-person-role block truncate text-white/60">{personRole(person.knownFor)}</span>
              </span>
              <ChevronRight className="search-person-chevron h-5 w-5 shrink-0 text-white/40" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
