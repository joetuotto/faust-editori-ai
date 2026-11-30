# 🔑 Tekoälyn avaimet

Päivitetty 30.11.2026. Tämän ohjeen aiempi versio neuvoi OpenAI-, Gemini- ja Anthropic-avainten käyttöön, avainten
kirjoittamiseen tiedostoon `electron.js` ja AI-paneelin chattiin. Ne eivät vastaa nykyistä sovellusta: FAUST ei ota
yhteyttä OpenAI:hin eikä Googleen itse (mallit tulevat Cherry Studion kautta tai Claudelta), chat-paneelia ei enää ole,
eikä avaimia kirjoiteta lähdekoodiin.

## Kaksi tekoälylähdettä

FAUST lähettää tekoälypyynnöt yhden pyyntökerroksen kautta (`src/services/ai/aiClient.js`, pääprosessissa
`utils/aiRequest.js`). Lähde valitaan kohdassa **Työkalut ▸ Tekoäly ▸ Tekoälyasetukset…**.

### 1. Cherry Studio (oletus)

- Cherry Studion paikallinen yhdyskäytävä samalla koneella. FAUST lukee yhdyskäytävän avaimen ja mallit Cherry
  Studion omista asetuksista itse (`utils/cherryStudio.js`), joten avainta ei tarvitse kopioida minnekään.
- Avaimen voi myös tallentaa FAUSTiin kohdassa Tekoälyasetukset… (Cherry Studion API-avain).
- **Testaa yhteys** ja **Hae mallit** ovat samassa paikassa.
- Lisätietoja: `docs/YHDYSKAYTAVA_2026-11.md`.

### 2. Claude (Anthropic)

- Clauden API-avaimen voi tallentaa kohdassa Tekoälyasetukset… tai antaa käynnistysympäristössä muuttujana
  `ANTHROPIC_API_KEY` (sovellus lukee tiedoston `.env`, jos sellainen on). Ympäristöstä annettua avainta ei voi vaihtaa
  sovelluksessa.

Mallit valitaan tehtävittäin (kirjoitus, muokkaus, analyysi) kohdassa Tietopaneeli ▸ Tekoäly ▸ Malli tehtävittäin.

---

## Testaus

1. Käynnistä Cherry Studio ja FAUST.
2. Työkalut ▸ Tekoäly ▸ Tekoälyasetukset… ▸ **Testaa yhteys**.
3. Kokeile jotakin tekoälytoimintoa, esimerkiksi Pikamuokkausta (`Cmd+K`) tai Liminal Engineä (`Cmd+Shift+K`).
4. Projektin asetukset ▸ Tekoälyn käyttö näyttää, miten pyyntö päättyi ja montako tokenia se käytti.

---

## Turvallisuus

⚠️ **Älä koskaan**:
- jaa API-avaimia julkisesti
- commitoi tiedostoa `.env` Gitiin
- kirjoita avaimia lähdekoodiin

✅ **Suositellaan**:
- anna FAUSTin lukea Cherry Studion avain itse, tai tallenna avain Tekoälyasetukset…-ikkunassa
- pidä `.env` tiedostossa `.gitignore`
- kierrätä avaimia säännöllisesti

FAUST ei seuraa tekoälyn kustannuksia rahassa; käyttöloki laskee pyynnöt ja tokenit. Hinnat näkyvät palveluntarjoajan
omassa palvelussa.

---

## Ongelmatilanteet

- **Avain puuttuu**: Cherry Studio ei ole käynnissä, tai yhdyskäytävä on pois päältä. Tallenna avain
  Tekoälyasetukset…-ikkunassa, tai käynnistä Cherry Studio ja valitse Hae mallit.
- **Avain hylättiin**: avain on vanhentunut tai väärä; tallenna uusi.
- **Mallia ei ole valittu**: valitse malli tehtävälle Tietopaneelin Tekoäly-välilehdellä.
- **Tekoäly pois -asetus päällä**: Työkalut ▸ Tekoäly ▸ Tekoäly pois.
