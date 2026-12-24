import '../css/manual.css';
import PlazaDocsView from '../../plaza/docs/PlazaDocsView';
import type { PlazaStore } from '../usePlaza';

export default function Manual({ s }: { s: PlazaStore }) {
  return s.route.view === 'docs' ? <PlazaDocsView route={s.route} navigate={s.navigate} /> : null;
}
