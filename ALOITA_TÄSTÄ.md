# 🜍 FAUST - Aloita tästä

**FAUST on kirjoitussovellus pitkille käsikirjoituksille.**

> *"Päivä ja yö eivät ole teemoja, vaan hermoston kaksi rytmiä."*

Päivitetty 30.11.2026. Tämän ohjeen aiempi versio kuvasi järjestelmiä, joita nykyisessä sovelluksessa ei ole
(GRIMOIRE, CONTEXTUS, Triple Keeper, useita rinnakkaisia chat-malleja ja tallentuvan chat-historian). Ne on poistettu
tästä ohjeesta. Tekoälyn nykyinen toiminta on kuvattu alla.

---

## 🚀 Pikastart

### 1. Käynnistä FAUST

```bash
cd "/Volumes/kovalevy 3/FAUST editori"
npm run build
npm start
```

Asennettu sovellus on `/Applications/FAUST.app`.

### 2. Ensimmäinen projekti

1. **Tiedosto ▸ Uusi projekti** (`Cmd+N`)
2. **Teema**: Näytä ▸ Teema: NOX (tumma) / DEIS (vaalea) (`Cmd+Shift+D`)
   - 🌑 **NOX** - yön mieli: kirjoittaminen, syvä keskittyminen
   - 🜕 **DEIS** - päivän mieli: suunnittelu ja rakenne
3. **Uusi luku**: Lisää ▸ Uusi luku (`Cmd+Shift+N`) ja kirjoita

### 3. Tekoäly

FAUST lähettää kaikki tekoälypyynnöt Cherry Studion paikallisen yhdyskäytävän kautta. Sovellus lukee yhdyskäytävän
avaimen itse, joten erillistä asetusta ei tarvita, kun Cherry Studio on käynnissä. Malli valitaan tehtävittäin
(kirjoitus, muokkaus, analyysi) kohdassa Tietopaneeli ▸ Tekoäly ▸ Malli tehtävittäin.

---

## 🜍 Tekoäly FAUSTissa

### Kirjoittaja päättää

- Tekoälyn teksti tulee käsikirjoitukseen vain **ehdotuksina** (Hyväksy / Hylkää) tai hyväksyttävänä
  **Tekoälyn luonnoksena**. Mikään toiminto ei kirjoita tekstiä suoraan.
- Luku, jossa on merkintä **Ei tekoälylle**, ei lähde mallille missään muodossa: ei tekstiä, tiivistelmää eikä kirjauksia.
- **Tekoäly pois** (Työkalut ▸ Tekoäly) sulkee kaikki tekoälytoiminnot. **Pysäytä tekoäly** (`Cmd+.`) pysäyttää
  käynnissä olevat pyynnöt.
- **Mitä malli näkee** -rivi ja **Näytä kehote** kertovat ennen lähetystä, mitä pyynnössä lähtee. Osia voi jättää pois
  kohdasta Muuta.
- **Käyttöloki**: Projektin asetukset ▸ Tekoälyn käyttö näyttää pyynnöt ja tokenit. Rahassa laskettuja kustannuksia ei
  seurata.

### Toiminnot

| Toiminto | Mistä | Mitä tekee |
|---|---|---|
| Pikamuokkaus | Muokkaa ▸ Pikamuokkaus… (`Cmd+K`) | Muokkaa valintaa tai kirjoittaa kohdistimeen ohjeesi mukaan; tulos ehdotuksina tai luonnoksena |
| Liminal Engine | Näytä ▸ Liminal Engine (`Cmd+Shift+K`) | Vastaa kysymyksiin kirjasta ja kirjoittaa pyydettäessä tekstiä luonnokseksi. Keskustelu elää vain istunnon ajan |
| Tarkistus | Näytä ▸ Tarkistus (`Cmd+3`) | Pika-arvio, Analysoi luku, Jatkuvuus ja Tarkista koko kirja; havainnot osoittavat kohtansa tekstissä |
| Jatkuvuuskirja | Työkalut ▸ Jatkuvuuskirja | Kirjaukset tapahtumista, tiloista, faktoista, ajasta ja lupauksista; Poimi kirjaukset ehdottaa, kirjoittaja vahvistaa |
| Tee tiivistelmä | Työkalut ▸ Tekoäly | Ehdottaa luvulle tiivistelmää, joka otetaan käyttöön vasta Ota käyttöön -painikkeella |
| Runko ja Magnum Opus | Tietopaneeli ▸ Luku ▸ Runko; Työkalut ▸ Tekoäly ▸ Magnum Opus ▸ Kirjoita rungosta | Kirjoittaa rungon askeleen kerrallaan luonnokseksi |
| Tunnista juonilangat | Projekti-välilehti | Ehdottaa juonilankoja, jotka tulevat juonilangoiksi vasta vahvistettuina |
| Suunnittele hahmot, Uusi hahmo | Työkalut | Ehdottaa hahmotyypeille arkkityypit, kysyy tarkentavat kysymykset ja luo hahmon profiilin |
| Kielenhuolto | Työkalut ▸ Tekoäly ▸ Kielenhuolto… | Korjausehdotukset kielivirheisiin |
| Muokkaa valintaa puhumalla | Työkalut ▸ Tekoäly | Sanele ohje; muutos tulee ehdotuksina |

Paikalliset työkalut (Tarinakansio, Etsi ja korvaa, Voikko-tarkistus, Kielen työkalut ilman tekoälyä) toimivat myös
Tekoäly pois -asetuksella.

---

## ⌨️ Pikanäppäimet

- `Cmd+S` Tallenna · `Cmd+O` Avaa · `Cmd+N` Uusi projekti
- `Cmd+Z` Kumoa · `Cmd+Shift+Z` Tee uudelleen
- `Cmd+F` Etsi · `Cmd+Alt+F` Etsi ja korvaa
- `Cmd+B` Lihavointi · `Cmd+I` Kursivointi
- `Cmd+1` Sivupalkki · `Cmd+2` Tietopaneeli · `Cmd+3` Tarkistus
- `Cmd+K` Pikamuokkaus · `Cmd+Shift+K` Liminal Engine · `Cmd+.` Pysäytä tekoäly
- `Cmd+Shift+J` Tarinakansio · `Cmd+Shift+T` Aikajana · `Cmd+Shift+R` Tutkimuskansio
- `Cmd+Shift+F` Keskittymistila · `Cmd+Shift+D` Teema

---

## 📤 Vienti

Tiedosto ▸ Vie… (`Cmd+E`).

---

## 📚 Dokumentaatio

- **README.md** - Yleiskuvaus
- **CLAUDE.md** - Kehittäjän pysyvät säännöt ja tarkistukset ennen commitia
- **FEATURE_STATUS.md** - Ominaisuuksien tila (alussa marraskuun 2026 tilanne)
- **docs/TEKOALYSUUNNITELMA_2026-11_PITKAT_TEKSTIT.md** - Pitkien tekstien tekoälysuunnitelma
- **docs/YHDYSKAYTAVA_2026-11.md** - Cherry Studion yhdyskäytävä

Versiohistoria, julkaisuraportit ja vikaraportit (CHANGELOG, VERSION_HISTORY, FINAL_RELEASE_SUMMARY ja muut) kuvaavat
sovelluksen aiempia versioita.

---

## 🔧 Vianmääritys

### Tekoäly ei vastaa

1. Onko Cherry Studio käynnissä samalla koneella?
2. Onko Tekoäly pois -asetus päällä (Työkalut ▸ Tekoäly)?
3. Onko tehtävälle valittu malli (Tietopaneeli ▸ Tekoäly)? Testaa yhteys: Työkalut ▸ Tekoäly ▸ Tekoälyasetukset….
4. Projektin asetukset ▸ Tekoälyn käyttö kertoo, miten viimeisimmät pyynnöt päättyivät.

### Teksti ei tallennu

- Tallenna `Cmd+S`; Tiedosto ▸ Tilannekuvat palauttaa aiemman tilan.

---

**Hyvää kirjoittamista! 🜍**
