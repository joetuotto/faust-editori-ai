# 🜍 FAUST

**Esoteerinen kirjoituseditori DEIS ja NOX -moodeilla**

> *"Päivä ja yö eivät ole teemoja, vaan hermoston kaksi rytmiä."*

Modernin UX/UI-filosofian, Scrivener-tyyppisen organisoinnin ja AI-avustajien yhdistelmä. Rakennettu Electronilla, Reactilla ja alkemian periaatteilla.

> **Marraskuu 2026.** Tekoälyä koskevat kohdat on päivitetty pitkien tekstien ohjelman jälkeen (suunnitelma:
> `docs/TEKOALYSUUNNITELMA_2026-11_PITKAT_TEKSTIT.md`). Kehittäjän pysyvät säännöt ja tarkistukset ovat tiedostossa
> `CLAUDE.md`. Muut kohdat kuvaavat sovelluksen ulkoasua ja perusominaisuuksia sellaisina kuin ne alun perin kirjattiin.

---

## 🌓 **DEIS & NOX - Kaksi tietoisuustilaa**

### 🜕 **DEIS - Päivän mieli (Light Mode)**
- Lämmin luunvalkoinen tausta (#F9F6F0)
- Messinki-kultaiset korostukset (#C89D5E)
- Rationaalinen, järjestävä, ilmava
- **Käyttö**: Ideointi, rakenteiden luonnostelu, hahmojen suhteet

### 🌑 **NOX - Yön mieli (Dark Mode)**
- Lämmin tummanruskea-musta tausta (#141210)
- Vanhan kullan hehku (#9A7B4F)
- Introspektiivinen, meditatiivinen, immersiivinen
- **Käyttö**: Kirjoittaminen, revisio, tematiikan syventäminen

**Rituaalinen vaihto**: Moodien välinen siirtymä on 1.2s valo-rituaali (fade → gradient swipe → reilluminate)

---

## ✨ **Ominaisuudet**

### 🜍 **Alkemialliset sigilit ja typografia**
- **EB Garamond** - Otsikot ja klassinen teksti
- **IBM Plex Mono** - Runko-teksti ja editori
- **Space Mono** - UI-elementit ja AI-paneelit
- **Sigilit**: 6 alkemiallista symbolia hover/click-animaatioilla

### 🎨 **World-Class UX/UI Design**
Integroitu viiden maailman huippusuunnittelijan filosofia:
- **Sagmeister & Walsh**: Emotionaalinen typografia, orgaaniset värikaaret
- **Pentagram/Bierut**: Typografinen harmonia, golden ratio, whitespace-arkkitehtuuri
- **Superside**: Design tokens, adaptiivinen layout
- **IDEO**: Kognitiivisen kuorman hallinta, mielentilan rakentaminen
- **Clement Mok**: Ajaton selkeys, semanttinen visuaalisuus

### 📚 **Scrivener-Style Ominaisuudet**
- **Inspector-paneeli**: Synopsis, status, tavoitteet, muistiinpanot per luku
- **Hierarkkinen rakenne**: Kansiot ja luvut
- **Projektin statistiikka**: Kokonaisword count, progress tracking
- **Metadata**: Per-item metadata + statukset

### 🤖 **Tekoäly (marraskuu 2026)**
- **Yksi pyyntökerros**: jokainen tekoälytoiminto lähettää pyyntönsä Cherry Studion paikallisen yhdyskäytävän kautta
  (`src/services/ai/aiClient.js`). Kullekin tehtävälle (kirjoitus, muokkaus, analyysi) valitaan malli kohdassa
  Tietopaneeli ▸ Tekoäly ▸ Malli tehtävittäin.
- **Kirjoittaja päättää**: tekoälyn teksti tulee käsikirjoitukseen vain ehdotuksina (Hyväksy / Hylkää) tai
  hyväksyttävänä Tekoälyn luonnoksena. Luku, jossa on merkintä Ei tekoälylle, ei lähde mallille missään muodossa.
- **Toiminnot**: Pikamuokkaus, Kielen työkalut, Tarkistus (Pika-arvio, Analysoi luku, Jatkuvuus), Jatkuvuuskirja,
  Tee tiivistelmä, Runko ja Magnum Opus (Kirjoita rungosta), Liminal Engine -avustaja, Tunnista juonilangat,
  Suunnittele hahmot ja Uusi hahmo sekä Muokkaa valintaa puhumalla.
- **Näkyvä kehote**: Mitä malli näkee -rivi ja Näytä kehote kertovat, mitä pyynnössä lähtee.
- **Käyttöloki**: pyynnöt ja tokenit kohdassa Projektin asetukset ▸ Tekoälyn käyttö. Dollarikustannuksia ei seurata.
- **Poistettu**: kirjoitustilat (työtavat), kustannusseuranta (CostOptimizer), AIProviderRouter, CharacterGenerator,
  pääprosessin käsittelijät `claude-api` ja `claude-api-stream`, keskustelumuistin kanavat ja Keskustelu-chat sekä
  `oldPaths.js`. Liminal Enginen keskustelu elää vain istunnon ajan eikä tallennu.

### ⌨️ **Täydelliset Pikanäppäimet**
- `Cmd+S` - Tallenna (automaattinen)
- `Cmd+Z` / `Cmd+Shift+Z` - Undo/Redo
- `Cmd+F` - Etsi & Korvaa
- `Cmd+B` / `Cmd+I` - Lihavointi / Kursivointi
- `Cmd+/` - Näytä kaikki pikanäppäimet
- `Cmd+Alt+I` - Inspector
- `ESC` - Sulje modaalit

### 📤 **Vienti (Export)**
- **PDF** - Ammattimaiset dokumentit
- **DOCX** - Word-yhteensopivuus (tulossa)
- **Markdown** - .md-tiedostot
- **HTML** - Web-valmis
- **TXT** - Puhdas teksti
- **RTF** - Rich Text Format

### 🚀 **Suorituskyky**
- **useMemo/useCallback**: Optimoidut renderöinnit
- **Debounced save**: 1.5s debounce tallennukselle
- **Throttled analytics**: Emotionaalinen analyysi 2s debounce
- **Large document detection**: 10k+ merkit optimoitu
- **LocalStorage**: Instant load/save

---

## 🖥️ **Asennus & Käyttö**

### **Kehitysympäristö**

```bash
# 1. Kloonaa repo
git clone https://github.com/yourusername/faust.git
cd faust

# 2. Asenna riippuvuudet
npm install

# 3. Käynnistä FAUST
npm start
```

### **Tuotantoversio (tulossa)**

```bash
# Rakenna sovellus
npm run build

# Luo jaettava paketti
npm run dist
```

---

## 📦 **Teknologia**

- **Electron 30** - Desktop-sovelluskehys
- **React 18** - UI-kirjasto (ilman JSX, pure `createElement`), koottu webpackilla tiedostoksi `dist/bundle.js`
- **CodeMirror 6** - Käsikirjoituksen editori
- **Cherry Studion yhdyskäytävä** - Tekoälypyynnöt (sovellus lukee yhdyskäytävän avaimen itse, `utils/cherryStudio.js`)
- **IPC (Inter-Process Communication)** - Electron main ↔ renderer

---

## 🎯 **Arkkitehtuuri**

```
faust/
├── app.js              # React UI (pääkomponentti)
├── electron.js         # Electron main process + IPC handlers
├── preload.js          # Electron preload (context bridge)
├── utils/              # Pääprosessin moduulit (tekoälypyynnöt, yhdyskäytävä, vienti)
├── src/components/     # Paneelit ja ikkunat
├── src/services/       # Testattava logiikka (CommonJS), mm. src/services/ai/
├── src/editor/         # CodeMirror-editorin osat
├── index.html          # HTML entry point
├── package.json        # Dependencies
└── README.md           # Tämä tiedosto
```

### **Keskeiset komponentit**

1. **KirjoitusStudio** (React) - Pääkomponentti
2. **Design Tokens** - Keskitetty tyyli-hallinta
3. **IPC Handlers** (Electron) - File I/O, export, menu actions
4. **Toast System** - Kauniit notifikaatiot
5. **Shortcuts Modal** - Pikanäppäinohje

---

## 🧪 **Testaus**

### **Perusominaisuudet**
- [x] Tallennus & lataus LocalStorageen
- [x] Undo/Redo historia (50 steps)
- [x] Find & Replace
- [x] Inspector metadata
- [x] Liminal Engine -avustaja (yksi pyyntökerros)
- [x] Export PDF/TXT/MD/HTML/RTF
- [x] Keyboard shortcuts
- [x] Toast notifications

### **Suorituskyky**
- [x] useMemo optimoinnit
- [x] Debounced save
- [x] Throttled analytics
- [x] Large document support

---

## 📝 **Käyttöohjeet**

### **1. Luo uusi projekti**
- `Tiedosto → Uusi projekti` tai `Cmd+N`

### **2. Lisää lukuja**
- Klikkaa `Käsikirjoitus` -kansio
- Klikkaa `+` -nappi sivupalkissa

### **3. Kirjoita**
- Valitse luku sivupalkista
- Kirjoita editorissa
- **Automaattinen tallennus** aktivoituu 1.5s tyhjäkäynnin jälkeen

### **4. Käytä Inspector-paneelia**
- `Cmd+Alt+I` tai klikkaa 🛈-ikonia
- Lisää synopsis, status, tavoite, muistiinpanot

### **5. Tekoäly**
- Liminal Engine: kysy kirjasta tai pyydä tekstiä; vastauksen voi lisätä luonnoksena tai ehdotuksena valintaan
- Pikamuokkaus: valitse tekstiä ja anna ohje; muutokset tulevat ehdotuksina
- Mallit valitaan tehtävittäin: Tietopaneeli ▸ Tekoäly ▸ Malli tehtävittäin

### **6. Vie valmis teos**
- `Tiedosto → Vie → PDF/DOCX/Markdown...`
- Valitse sijainti
- Valmis!

---

## 🎨 **Design Philosophy**

### **Typografia**
- **Font**: System fonts (-apple-system, SF Pro)
- **Sizes**: Fibonacci/Golden ratio (13px, 17px, 27px, 44px)
- **Line height**: 1.6 (optimal reading)
- **Letter spacing**: Minimaalinen (0-0.02em)

### **Colors**
- **Primary**: #0a84ff (Blue)
- **Success**: #30d158 (Green)
- **Warning**: #ff9f0a (Orange)
- **Error**: #ff453a (Red)
- **Background**: Gradient dark grays

### **Spacing**
- **Base**: 8px grid
- **Scale**: 4px, 8px, 12px, 16px, 24px, 32px, 48px, 72px

### **Emotional Arc**
Värit reagoivat tekstin tunnetilaan:
- **Positiivinen** → Lämpimät sävyt (pink)
- **Negatiivinen** → Kylmät sävyt (blue)
- **Neutraali** → Klassinen tumma

---

## 🐛 **Tiedossa olevat rajoitukset**

1. **Tekoäly** vaatii Cherry Studion yhdyskäytävän käynnissä samalla koneella
2. **DOCX-vienti**: Tulee tulevassa versiossa
3. **Cloud sync**: Ei vielä pilvisynkronointia
4. **Collaboration**: Ei reaaliaikaista yhteistyötä

---

## 🚀 **Tulevat ominaisuudet**

- [ ] DOCX-vienti täydellä muotoilulla
- [ ] Cloud backup (Google Drive, Dropbox)
- [ ] Auto-update
- [ ] Crash reporting

---

## 📄 **Lisenssi**

MIT License - Vapaa käyttöön ja muokkaukseen.

---

## 👨‍💻 **Tekijä**

Rakennettu Claude AI:n ja Cursorin avulla, yhdistäen maailman parhaiden suunnittelijoiden periaatteet yhteen saumattomaan kirjoituskokemukseen.

**Versio**: 1.0.0  
**Viimeisin päivitys**: 30.11.2026 (tekoälyn kuvaus)

---

## 🙏 **Kiitokset**

- **Sagmeister & Walsh** - Emotionaalinen rohkeus
- **Pentagram / Michael Bierut** - Typografinen täydellisyys
- **Superside** - Skaalautuvuus
- **IDEO** - Kokemuksellisuus
- **Clement Mok** - Ajaton selkeys
- **Scrivener** - Kirjoittajan työkalu
- **Cursor** - AI-avusteinen kehitys

## Offline Mode

FAUST toimii täysin offline core-toiminnoissa (kirjoittaminen, tallennus, UI ja layout). Tekoälytoiminnot lähettävät pyyntönsä Cherry Studion yhdyskäytävän kautta, joten ne vaativat yhdyskäytävän ja sen malleille yhteyden. Tekoäly pois -asetus (Työkalut ▸ Tekoäly) sulkee kaikki tekoälyn ovet. Fontit ja React bundlattu paikallisesti webpack:lla. Rakenna offline-asennus npm run build:lla.


