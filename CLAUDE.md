# FAUST editori

FAUST on kirjoitussovellus pitkille käsikirjoituksille: Electron 30, React 18 ja CodeMirror 6. `app.js` on yksi React-komponentti, jonka webpack kokoaa tiedostoksi `dist/bundle.js`. Pääprosessi on `electron.js`, ja sen moduulit ovat kansiossa `utils/`. Uudet osat ovat omina tiedostoinaan kansioissa `src/components/`, `src/services/` ja `src/editor/`.

## Lue ensin

- `.claude-tyotila/LOPPURAPORTTI.md`: mitä on tehty, avoimet päätökset ja tiedossa olevat puutteet.
- `.claude-tyotila/JATKA_TASTA.md`: työn vaiheet aikajärjestyksessä.
- `docs/TEKOALYSUUNNITELMA_2026-11_PITKAT_TEKSTIT.md`: käynnissä oleva suunnitelma (askeleet P0–P10).
- `.claude-tyotila/pitkat/contract.md`: suunnitelman toteutuksen sitovat päätökset.
- `.claude-tyotila/scratchpad/impl/lead-decisions.md`: aiemmat sitovat päätökset. Sanasto on tiedostossa `.claude-tyotila/scratchpad/menu-spec.md` (osa A) ja ulkoasun säännöt tiedostossa `.claude-tyotila/scratchpad/visual-spec/visual-foundations.md`.

Kansio `.claude-tyotila/` ei ole versionhallinnassa.

## Säännöt

- Vastaa suomeksi. Käyttöliittymän tekstit ovat suomea.
- Nimet FAUST, NOX, DEIS, Liminal Engine, Magnum Opus ja sigilit säilyvät. Ne saavat suomenkielisen selitteen, niitä ei nimetä uudelleen.
- Tekoälyn teksti ei pääse käsikirjoitukseen ilman kirjoittajan hyväksyntää. Reitit ovat ehdotuskerros ja Tekoälyn luonnos.
- Luku, jossa on merkintä Ei tekoälylle, ei lähde mallille missään muodossa.
- Tiedostoa `.env` ei avata. Avaimia ei tulosteta, kirjata eikä tallenneta. Sovellus lukee Cherry Studion yhdyskäytävän avaimen itse (`utils/cherryStudio.js`). Raakakutsuihin käytetään skriptiä `.claude-tyotila/pitkat/harness/withkey.py`.
- Omistajan omaa profiilia (`~/Library/Application Support/faust`) ei muuteta. Sovellus ajetaan testeissä testiprofiililla: `.claude-tyotila/pitkat/harness/kaynnista-dev.sh <nimi>`.
- Commitit tehdään haaraan `cherry-gateway-codemirror`. GitHubiin pushataan vain, kun omistaja pyytää.
- Uusia npm-riippuvuuksia ei lisätä, eikä mitään ladata tai asenneta ilman lupaa.
- Toimivaa ominaisuutta ei poisteta ilman omistajan päätöstä.
- Tyylit tulevat suunnittelujärjestelmän muuttujista ja luokista (`styles/faust-tokens.css`, `styles/faust-components.css`). Uusia kovakoodattuja värejä ei lisätä.

## Tarkistukset ennen commitia

```bash
npm test
npm run build
node scripts/check-bundle.js
node scripts/check-undef.js
node scripts/check-tokens.js
npm run verify-build
```

Jest ei lataa ES-moduuleja, joten testattava logiikka kirjoitetaan CommonJS-moduuleihin. Uusi moduuli saa rivinsä taulukkoon `MODULES` tiedostossa `test/wiring.contract.test.js`.

## Paketti ja asennus ilman latauksia

```bash
npm run build
npx --no-install electron-builder --mac dir --arm64 -c.electronDist=node_modules/electron/dist -c.npmRebuild=false
npx --no-install electron-builder --mac dmg --arm64 --prepackaged dist-installer/mac-arm64/FAUST.app -c.npmRebuild=false
```

Asennettu sovellus on `/Applications/FAUST.app`. Sitä ei vaihdeta, kun omistajan FAUST on käynnissä.
