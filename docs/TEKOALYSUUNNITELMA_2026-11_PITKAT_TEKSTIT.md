# FAUST ja pitkät tekstit: toteutussuunnitelma

28.11.2026. Jatkoa raportille `docs/TEKOALYTUTKIMUS_2026-11.md` (16.11.2026). Koodin tila: commit `2eb19d2`.

## 1. Yhteenveto

Marraskuun uudistus rakensi turvallisen reitin tekoälyn tekstille (ehdotuskerros, pikamuokkaus, kielenhuolto, Tarkistus, kontekstin kokoaja). Tämä suunnitelma koskee sitä, mikä pitkässä käsikirjoituksessa vielä puuttuu: kirjan muisti, johon voi luottaa, ja vanhat toiminnot, jotka eivät vielä käytä uutta reittiä.

**Kolme asiaa koodista.** Ne on luettu koodista 28.11.2026 (luku 3).

1. Kirjan muisti on tiivistelmien varassa. Jatkuvuustarkistus ja kontekstin kokoaja saavat aiemmista luvuista vain 600 merkin tiivistelmän lukua kohti. Aiempien lukujen tekstiä ei lähetetä, eikä tiivistelmän ikää tiedetä.
2. Yhdeksän toimintoa kulkee yhä vanhaa reittiä: Analysoi luku, Pika-arvio, Tee tiivistelmä, Magnum Opus, Kirjoita tekoälyn kanssa, Liminal Engine, Keskustelu, johdonmukaisuustarkistus ja juonilankojen tunnistus. Ne eivät käytä kontekstin kokoajaa, mallirooleja, ehdotuskerrosta eivätkä lainausten ankkurointia.
3. Vanhassa reitissä on vikoja. Magnum Opus ei lähetä mallille luvun otsikkoa eikä tiivistelmää (kaksi eri virhettä). Pika-arvio lukee luvusta vain 2 000 ensimmäistä merkkiä, ja sen kehotteessa on esimerkkinä pistemäärä 7,5. Tämän päivän testissä Pika-arvio antoi juuri 7,5/10 ja ehdotti korjaamaan ellipsin, jota tekstissä ei ollut.

**Kolme asiaa tutkimuksesta** (luku 2).

1. Pitkän tekstin johdonmukaisuus on yhä mallien heikoin kohta, ja virheet lisääntyvät pituuden mukana. Yleisimmät virheet koskevat faktoja ja yksityiskohtia sekä aikajärjestystä.
2. Uusimmat menetelmät pitävät erillistä kirjaa hahmojen tilasta, tapahtumista ja avoimista lupauksista. Tiivistelmä ei riitä, ja mallin tekemä tiivistelmä tuo itse lisää juoniaukkoja.
3. Mallin palaute luovasta tekstistä on kohtalaisen luotettavaa vain vertailuna. Lukijoiden ja kirjoittajien tutkimukset suosivat pieniä, pyydettyjä ehdotuksia kokonaisten tekstien sijaan.

**Suositus.** Kymmenen askelta kolmessa vaiheessa (luku 4):

- **Vaihe 1, kirjan muisti (P0–P5):** mallikoe, pienet korjaukset, tiivistelmät näkyviksi, analyysit Tarkistukseen, Jatkuvuuskirja ja jatkuvuustarkistus sitä vasten. Noin 17–27 työpäivää.
- **Vaihe 2, haku ja kirjoittaminen rungosta (P6–P8):** Voikon perusmuodot Tarinakansioon ja hakuun, kohtausrunko ja Magnum Opus uuteen muotoon. Noin 10–16 työpäivää.
- **Vaihe 3, yksi avustaja (P9–P10):** Liminal Engine uudelle reitille ja, jos mallit tukevat, lukemaan käsikirjoitusta itse. Noin 9–15 työpäivää.

Yhteensä noin 36–58 työpäivää. Luvut ovat karkeita, koska mitään ei ole vielä ajettu. Vaiheen 1 jälkeen voi pysähtyä: kaikki siihen asti tehty on käytössä ilman seuraavia vaiheita.

**Mitä ei tehdä** (luku 5): koko kirjan kirjoittamista yhdellä ajolla, Tarinakansion päivittämistä ilman vahvistustasi, numeerisia laatuarvioita eikä lukijapersoonia.

Nimet FAUST, NOX, DEIS, Liminal Engine, Magnum Opus ja sigilit säilyvät. Muutokset koskevat sitä, mitä nimien takana tapahtuu.

## 2. Mitä tutkimus ja tuotteet sanovat

Lähteet on luettu 28.11.2026. Useimmista luettiin HTML-versio osittain ja loput mallin tekemän tiivistelmän kautta, joten yksittäiset luvut kannattaa tarkistaa alkuperäisestä ennen kuin niihin vedotaan muualla. Lähdeluettelo on luvussa 8.

### 2.1 Muisti ja tilan seuranta

- Tarinageneroinnin katsaus (EACL 2026) toteaa, että paikallinen sujuvuus on parantunut selvästi, mutta koko teoksen johdonmukaisuus on yhä vaikeaa, ja syynä on muisti.
- **NSTAgent** (2026) pitää kirjaa kolmesta asiasta: hahmojen tilasta (sijainti, tavoite, suhteet, tieto, omaisuus, kunto), menneistä tapahtumista ja tulevista vaatimuksista eli avoimista lupauksista, jotka poistetaan, kun ne on lunastettu. Kirja päivitetään kerran jokaisen luvun jälkeen. 100 000 sanan tarinoissa se tuotti vähemmän ristiriitoja kuin liukuva tiivistelmä (7,2 vastaan 11,8 DeepSeek-V4-Flash-mallilla). 10 000 sanassa eroa ei ollut. Menetelmä käyttää työkalukutsuja, ja kirjoittajien oma arviointimalli on epätarkka.
- **DOME** (NAACL 2025) tallentaa muistiin nelikoita (kuka, mitä, kenelle tai mille, missä luvussa) ja hakee niitä hahmon mukaan. Kirjoittajat raportoivat ristiriitojen vähentyneen. Tarinat olivat lyhyitä (keskimäärin noin 7 100 sanaa).
- *Raja:* molemmat tutkivat mallin kirjoittamaa englanninkielistä tekstiä. Suomesta tai ihmisen kirjoittamasta käsikirjoituksesta ei ole mittausta.

### 2.2 Jatkuvuusvirheiden tunnistus

- **ConStory-Bench** (2026) tutki mallien kirjoittamia 8 000–10 000 sanan tarinoita. Virheiden määrä kasvaa suunnilleen suoraan pituuden mukana. Yleisimmät luokat ovat faktojen ja yksityiskohtien ristiriidat sekä aikajana ja juonen logiikka. Faktat asetetaan yleensä tarinan alkupuolella (15–30 %), ja ristiriidat kasautuvat keskelle (40–60 %). Tarkistin poimii ensin faktat luokittain, vertaa niitä pareittain ja kirjaa molemmat ristiriitaiset kohdat lainauksineen. Istutetuilla virheillä sen tarkkuus oli hyvä mutta kattavuus kohtalainen (noin 0,88 ja 0,55).
- **FlawedFictions** (2025): lyhyissä tarinoissa (noin 700 sanaa) paras malli löysi juoniaukot yhtä hyvin kuin ihmiset. Pidemmissä (1 200–4 000 sanaa) paras malli oli tuskin parempi kuin vastaus "ei virhettä". Mallien tekemissä tiivistelmissä oli yli 50 % enemmän juoniaukkoja kuin alkuperäisissä tarinoissa.
- *Johtopäätös FAUSTille:* koko kirjaa ei anneta mallille kerralla etsittäväksi. Ristiriita haetaan vertaamalla yhtä lukua vahvistettuihin kirjauksiin, ja havainto näyttää molemmat kohdat. Tiivistelmää ei pidetä luotettavana lähteenä yksityiskohdille.

### 2.3 Suunnitelma ennen tekstiä

- Lähes kaikki pitkän tekstin menetelmät jakavat työn runkoon ja tekstiin. DOME tarkentaa runkoa kirjoittamisen edetessä. PLOTTER (2026) rakentaa ensin tapahtumien syy-seurausverkon ja muuttaa sen kohtausaskeliksi.
- Marraskuun raportti (kohta 4.13) päätyi samaan toisesta suunnasta: kokonaisesta generoidusta luonnoksesta säilyy vähän, lyhyitä ehdotuksia hyväksytään paljon.

### 2.4 Palautteen luotettavuus

- **LitBench** (EACL 2026): kun malli vertaa kahta tarinaa, paras valmis malli on ihmisten kanssa samaa mieltä 73 %:ssa pareista ja tehtävään koulutettu malli 78 %:ssa. Mittaus koskee vertailua, ei yksittäisen tekstin pisteytystä.
- Myötäilystä luovassa yhteistyössä on yksi pieni kartoitus (24 tulostetta, yksi malli). Myötäilyä löytyi 91,7 %:sta tulosteista, mutta arvioijat olivat siitä keskenään huonosti samaa mieltä. Näyttö on alustavaa.
- *Johtopäätös:* yksittäisen luvun numeroarvio ei nojaa mihinkään mitattuun. Palaute kannattaa pyytää nimettynä tarkistuksena, jonka jokainen havainto osoittaa tekstikohtaan.

### 2.5 Kontekstin pituus

- Chroman selvitys (2025, 18 mallia) ja Du ym. (2025) päätyvät samaan: tulos heikkenee syötteen pidentyessä, vaikka tarvittava tieto olisi mukana ja malli löytäisi sen. Du ym. raportoivat 13,9–85 %:n heikkenemisen ja ehdottavat, että malli ensin poimii olennaisen ja ratkaisee tehtävän lyhyemmästä syötteestä.
- *Johtopäätös:* mallin todellinen ikkuna kannattaa mitata, mutta sitä ei täytetä koko kirjalla. Kontekstin kokoajan valikoiva tapa on oikea, ja kirjaukset ovat juuri tällainen etukäteen poimittu, lyhyt lähde.

### 2.6 Omistajuus ja yhdenmukaistuminen

- "Who Owns the Text?" (2026, 176 osallistujaa, lyhyitä asiatekstejä): tekoälyn apu laski kirjoittajan omistajuuden tunnetta noin yhden pisteen seitsemän pisteen asteikolla. Oman tekstinäytteen käyttö palautti siitä vajaan puolet. Kirjoittajat suosittelevat viittä asiaa: apu vain pyydettäessä, pienet ehdotukset kokonaisten tekstien sijaan, oma ääni ankkuriksi, persoona yleisönä eikä kirjoittajana ja alkuperän näyttäminen päätöshetkellä.
- Ennakkorekisteröity koe (2026): tekoälyn luonnoksiin vahvasti nojaavat tuottivat keskenään samankaltaisempia tarinoita. Pitkän ajan vaikutuksia ei tutkittu, ja yksi pitkittäisaineistoon perustuva tutkimus kiistää yhdenmukaistumisen.
- Tyylin jäljittely (Chakrabarty ym., ei vertaisarvioitu): asiantuntijalukijat pitivät kirjailijan koko tuotannolla hienosäädettyä mallia parempana kuin ammattikirjoittajaa, mutta pelkillä esimerkeillä ohjattua mallia selvästi huonompana. Otteet olivat enintään 450 sanaa.
- *Johtopäätös:* FAUSTin uusi reitti vastaa kolmea viidestä suosituksesta jo nyt: apu tulee vain pyydettäessä, ehdotukset ovat pieniä ja alkuperä näkyy päätöshetkellä. Vanha reitti (Magnum Opus, Lisää luvun loppuun) rikkoo niitä. Omat tekstinäytteet ovat halpa kokeilu, mutta niiden hyöty on epävarma (kokeilu luvun 4 lopussa).

### 2.7 Tuotteet vuonna 2026

- **Sudowrite** (12.5.2026): keskustelu voi muokata dokumentteja ja luoda uusia. Feedback lukee käsikirjoituksen, käyttää Story Biblea ja jättää reunakommentteja, joissa on ehdotettu muokkaus tai seuraava askel. Sen voi ajaa usealle dokumentille.
- Useat uudet tuotteet (esimerkiksi Novarrium ja Inkfluence) mainostavat tarinakansiota, joka täyttyy ja päivittyy käsikirjoituksesta itsestään. Tiedot ovat valmistajien omia, eikä riippumatonta testiä löytynyt.
- Novelcrafterin vuoden 2026 muutoksista ei löytynyt päivättyä tietoa.

### 2.8 Korjaukset 28.11.2026 keskustelussa sanottuun

- Sanoin, että Tarkistus hylkää havainnon, jonka lainausta ei löydy. Oikeasti havainto säilyy ja saa merkinnän, ettei sijaintia löytynyt (`findings.js:93`).
- Sanoin LitBenchin osoittavan, että mallit arvioivat luovaa tekstiä epäluotettavasti. Tarkempi tulos on yllä: vertailussa 73 %, eikä yksittäisen tekstin pisteytystä mitattu.
- Myötäilyä koskeva näyttö on yhden pienen kartoituksen varassa.

## 3. Lähtötilanne koodissa

Luettu koodista 28.11.2026 (commit `2eb19d2`). Mitään ei ajettu tätä varten, paitsi Pika-arvio päivän asennustestissä. Magnum Opuksen ja Pika-arvion kohdat on luettu kahdesti.

| Toiminto | Reitti | Mitä malli saa | Mihin tulos menee |
|---|---|---|---|
| Tarkistus (täytesanat, kliseet, lukupalaute, omat) | uusi (`reviewPass.js`, rooli analyysi) | luku enintään 6 000 merkin erissä | havainnot `chapter.findings`, lainaukseen ankkuroituna |
| Jatkuvuustarkistus | uusi | luvun erä, Tarinakansion merkinnät ja aiempien lukujen tiivistelmät (600 merkkiä/luku, yhteensä 6 000) | havainto, jolla on viite Tarinakansioon tai tiivistelmään |
| Kielenhuolto, Pikamuokkaus, Tekoälyn luonnos | uusi (roolit muokkaus ja proosa) | kontekstin kokoajan osat | ehdotuskerros |
| Analysoi luku | vanha (`callAIWithMode` → `claude-api`) | luku, englanninkielinen kehote, vastaus JSON | `aiQuality`, `notesAI`, `synopsisAI` suoraan lukuun |
| Pika-arvio | vanha | luvun 2 000 ensimmäistä merkkiä | `aiQuality.score` ja `suggestions` |
| Tee tiivistelmä | vanha | luku | `synopsisAI`, ja `synopsis`, jos omaa ei ole |
| Magnum Opus | vanha, ei suoratoistoa | kirjan nimi, 8 000 viimeistä merkkiä aiemmista luvuista, hahmojen nimet | korvaa luvun tekstin, vanha teksti talteen versiona |
| Kirjoita tekoälyn kanssa… | vanha (`HybridWritingFlow`) | oma kehote | lisätään luvun loppuun |
| Liminal Engine | vanha, ei suoratoistoa | otsikot, tila, valinta | korvaa valinnan |
| Keskustelu | vanha, suoratoisto | otsikot, viisi hahmon nimeä, luvun tiivistelmä ja 500 viimeistä merkkiä | Lisää luvun loppuun kirjoittaa suoraan tekstiin |
| Tarkista johdonmukaisuus (Projekti-välilehti) | vanha | viisi mainintavirkettä lukua kohti | reunamerkinnät |
| Tunnista juonilangat (Projekti-välilehti) | vanha | oma kehote | `project.plotThreads` |

**Havainnot, joihin askeleet nojaavat:**

- **Magnum Opus, yksi luku:** `app.js:3264` antaa otsikon merkkijonona, mutta `BatchProcessor.generateChapter` odottaa oliota `{title, synopsis, notes}` (`BatchProcessor.js:103`). Kehotteeseen tulee "CHAPTER n: undefined", eikä tiivistelmää ole mukana.
- **Magnum Opus, kaikki luvut:** rungot rakennetaan muotoon `{title, outline}` (`app.js:3426`), mutta kehote lukee kentän `outline.synopsis` (`BatchProcessor.js:253`). Tiivistelmä jää siis tässäkin pois.
- **Pika-arvio:** kehote on `app.js:3084–3089`. Siinä on esimerkkivastaus `{"score": 7.5, …}`, ja tekstistä lähetetään 2 000 merkkiä.
- **Vanhat analyysit eivät tarkista mitään tekstistä.** Vastaus vain jäsennetään JSONina.
- **Kumpikaan keskustelu ei lähetä aiempia vuoroja**, eikä kumpikaan saa Tarinakansiota.
- **Tiivistelmä:** kentät `synopsis`, `synopsisManual`, `synopsisAI`; `readSummary` lukee ensimmäisen ei-tyhjän (`contextBuilder.js:156`). Muokkaus onnistuu vain Kaikki luvun tiedot -lomakkeessa (`ChapterSheetModal.js:428`). Tiivistelmällä ei ole aikaleimaa, eikä tekstin muokkaus päivitä luvun `modified`-kenttää.
- **Tarinakansio:** merkinnässä on nimi, aliakset, poissulut, kuvaus, muistiinpanot ja tila. Mallille lähtee vain kuvaus. Maininnat tunnistetaan sanan alun perusteella (`termMatch.js`), joten astevaihtelu (Pekka → Pekan) jää huomaamatta ilman aliasta. Merkinnällä ei ole "voimassa luvusta N" -tietoa eikä linkkiä tekstikohtiin, eikä merkintöjä poimita käsikirjoituksesta.
- **Voikko:** jokainen kutsu käynnistää uuden prosessin (`utils/voikko.js:159`). Perusmuodot saa `voikko:analyze`-kutsusta.
- **Haku:** käy tekstin läpi rivi riviltä, eikä hakemistoa ole. Kaikki luvut -valinta näyttää käyvän vain ylätason luvut, ei alilukuja (`app.js:878`). Tätä ei ole varmistettu sovelluksessa. Sama koskee vanhoja analyyseja, jotka etsivät luvun `project.structure.find`-kutsulla.
- **Työkalukutsut:** pyyntökerros ei päästä niitä läpi (`aiRequest.js:82`, `:182`), eikä vastauksen käsittely tunne `tool_use`-lohkoja (`:570`).
- **Suunnittelukentät:** luvulla ei ole runkoa tai askelia. Lomakkeessa on tiivistelmän lisäksi avainkohtaukset, tavoitteet, konfliktit, lopputulos ja tunnekaari. Korttinäkymässä mitään ei voi muokata.
- **Vanha jatkuvuusjärjestelmä:** `StoryContinuityTracker` (`project.continuity`) tunnistaa nimiä ja paikkoja tekstistä ilman mallia. Sitä käyttää vain Magnum Opus.

## 4. Askeleet

Säännöt ovat samat kuin marraskuun raportissa: jokainen askel on oma moduulinsa testeineen ja päättyy kohtaan "Valmis, kun". Uusi paneeli on oma komponenttitiedostonsa. Mikään askel ei päästä tekoälyn tekstiä käsikirjoitukseen ilman hyväksyntää. Työmäärät: S on 1–2 päivää, M 3–5 ja L 6–10.

### P0 Mallikoe ennen rakentamista (1 pv, ei muutoksia sovellukseen)

- **Mitä:** kolme koetta omalla tekstilläsi ja yhdyskäytävän malleilla.
  1. *Poiminta.* Ota kolme omaa lukuasi. Aja niille suunniteltu poimintakehote (P4) kahdella tai kolmella mallilla. Laske: montako kirjausta, moniko lainaus löytyy tekstistä merkilleen, moniko kirjaus on väärä tai keksitty ja mitä olennaista jäi pois.
  2. *Ristiriidat.* Istuta myöhempään lukuun kymmenen ristiriitaa (silmien väri, viikonpäivä, kuka tietää mitä, esineen sijainti). Aja tarkistus kahdesti: tiivistelmiä vasten (nykyinen) ja vahvistettuja kirjauksia vasten. Laske löydetyt ja väärät hälytykset.
  3. *Työkalukutsut.* Lähetä yhdyskäytävän `/v1/messages`-osoitteeseen pyyntö, jossa on yksi työkalu, jokaisella mallilla. Kirjaa, palauttaako malli `tool_use`-lohkon.
- **Miksi:** tutkimukset koskevat englantia ja mallin omaa tekstiä. Suomen taivutus ja oma tyylisi ratkaisevat, kannattaako P4 ja P5 rakentaa ja millä mallilla. Sama periaate kuin marraskuun askeleessa 0.
- **Valmis, kun:** tiedät mallin, jolla poiminnan lainauksista löytyy tekstistä vähintään yhdeksän kymmenestä ja vääriä kirjauksia on korkeintaan yksi kymmenestä, tai tiedät, ettei sellaista ole. Jälkimmäisessä tapauksessa P4 tehdään käsin täytettävänä ilman poimintaa ja P5 jää pois.

### P1 Pienet korjaukset ja pohjatyöt (S, 1–2 pv)

- **Mitä:**
  - Tekstin muokkaus päivittää luvun aikaleiman (`textModified`), ja tiivistelmän tallennus omansa (`synopsisAt`). Näistä saadaan "tiivistelmä on vanhempi kuin teksti".
  - Haku ja vanhat analyysit käyvät myös aliluvut. Ensin todetaan sovelluksessa, onko vika todellinen.
  - Magnum Opuksen kaksi runkovirhettä korjataan, jos Magnum Opus jää käyttöön ennen askelta P8. Jos päätät piilottaa sen siihen asti (päätös 3), korjausta ei tarvita.
- **Miten FAUSTissa:** `updateChapterContent` (`app.js:1272`) ja `setChapterText` (`:2149`) asettavat aikaleiman. `handleChapterSheetSave` (`:574`) ja `summaryFields` (`oldPaths.js:166`) asettavat tiivistelmän leiman. Luvun haku yhteen apufunktioon, joka kulkee puun läpi samoin kuin `collectChapters` viennissä.
- **Valmis, kun:** vanha tiedosto aukeaa ilman leimoja (leima puuttuu = ikä tuntematon), alilukuun kirjoitettu sana löytyy haulla ja testit kattavat nämä.

### P2 Tiivistelmä näkyväksi ja ajan tasalle (S–M, 2–4 pv)

- **Mitä:** Luku-välilehdelle tulee Tiivistelmä-kenttä, jota voi muokata suoraan. Sen alla lukee, kumpi teksti on käytössä (oma vai tekoälyn) ja onko tiivistelmä vanhempi kuin luvun teksti. Tee tiivistelmä siirtyy uudelle reitille: rooli analyysi, kontekstin kokoaja, tulos näytetään vanhan rinnalla ja otetaan käyttöön vasta hyväksynnällä. Oma tiivistelmäsi ei koskaan korvaudu itsestään.
- **Miksi:** tiivistelmä on jo nyt kirjan muisti (se lähtee jokaiseen pyyntöön), mutta sitä ei näe kirjoittaessa. Mallin tiivistelmissä on tutkimuksen mukaan enemmän juoniaukkoja kuin alkuperäisessä, joten kirjoittajan pitää nähdä ja korjata ne. Marraskuun raportin kohta 5.8, josta puuttui tämä viimeinen osa.
- **Miten FAUSTissa:** kenttä Luku-välilehdelle (`app.js:7079`), sama tallennuspolku kuin lomakkeessa. Vanha `generateSynopsis` (`app.js:3037`) korvataan `aiClient`-kutsulla. Kontekstin kokoajan Mitä malli näkee -rivi merkitsee vanhentuneen tiivistelmän.
- **Työmäärä:** S–M. **Vaikutus:** keskisuuri, ja edellytys askelille P4 ja P5.
- **Valmis, kun:** muutat lukua, ja välilehti sekä Mitä malli näkee -rivi kertovat tiivistelmän vanhentuneen. Uusi tiivistelmä ei korvaa omaasi ilman hyväksyntää.

### P3 Analyysit Tarkistukseen (M, 3–5 pv)

- **Mitä:** Pika-arvio ja Analysoi luku ajavat Tarkistuksen nimettyjä tarkistuksia. Pika-arvio on yksi nopea tarkistus koko luvusta ("kolme tärkeintä korjattavaa"), Analysoi luku ajaa valitun joukon. Jokainen havainto osoittaa lainaukseen. Jos lainausta ei löydy tekstistä, havainto saa merkinnän "sijaintia ei löytynyt", kuten Tarkistuksessa nyt. Numeroarvio poistuu (päätös 2). Sigilit ja nimet säilyvät.
- **Miksi:** vanha Pika-arvio lukee vain luvun alun, toistaa kehotteen esimerkkipisteen ja voi ehdottaa korjausta asiaan, jota tekstissä ei ole. Uusi reitti on jo olemassa ja testattu. Tämä on marraskuun raportin kohta 5.10 vietynä loppuun.
- **Miten FAUSTissa:** `runQuickCheck` ja `runAnalyze` (`app.js:3161–3178`) kutsuvat `reviewController`ia. Kaksi uutta oletustarkistusta tiedostoon `reviewChecks.js`. Laatuarvion näyttö (`app.js:5918`, `:6184`) ja Parannusehdotukset-osio (`:7217`) korvautuvat Tarkistuksen havaintojen määrällä ja linkillä. Vanhat kentät `aiQuality` ja `notesAI` jäävät tiedostoon luettaviksi, mutta niihin ei enää kirjoiteta.
- **Työmäärä:** M. **Vaikutus:** korkea suhteessa työhön, koska Pika-arvio on työkalupalkissa.
- **Riskit:** jos pidät numerosta, sen poisto tuntuu menetykseltä. Vaihtoehto on jättää vanha arvio näkyviin merkinnällä "vanha arvio" siihen asti, kun luku tarkistetaan uudelleen.
- **Valmis, kun:** Pika-arvio ei tuota yhtään havaintoa, jota ei voi avata tekstikohtaan tai jossa ei ole merkintää puuttuvasta sijainnista, ja se lukee koko luvun.

### P4 Jatkuvuuskirja (L, 6–9 pv)

- **Mitä:** jokaisella luvulla on lista kirjauksia: mitä luvussa tapahtuu ja mikä sen jälkeen on totta. Kirjauksella on laji, lainaus luvusta ja tila.
  - *Lajit:* **Tapahtuma** (kuka teki mitä), **Tila** (hahmon sijainti, tieto, omaisuus, kunto tai suhde luvun lopussa), **Fakta** (yksityiskohta maailmasta tai henkilöstä: ikä, väri, etäisyys), **Aika** (päivä, kellonaika, kesto) ja **Lupaus** (avoin asia, joka pitää myöhemmin lunastaa).
  - *Tilat:* ehdotettu, vahvistettu, hylätty. Lupauksella lisäksi avoin tai lunastettu.
  - Poimi kirjaukset -toiminto ehdottaa kirjaukset luvusta. Mikään ei ole voimassa ennen kuin vahvistat sen. Voit myös kirjoittaa kirjauksen itse valitsemalla tekstiä.
  - Jos lainauksen kohta muuttuu, kirjaus saa merkinnän "lähde muuttunut".
- **Miksi:** tämä on NSTAgentin kolmijako (hahmon tila, tapahtumat, avoimet vaatimukset) ja ConStory-Benchin kaksi yleisintä virheluokkaa (faktat, aika) kirjoittajan omana, tarkistettavana aineistona. Lainaus tekee jokaisesta kirjauksesta todennettavan. Vahvistus pitää väärät poiminnat pois kaanonista, mitä automaattisesti päivittyvät tarinakansiot eivät tee.
- **Miten FAUSTissa:**
  - Puhdas moduuli `src/services/story/ledger.js`: kirjauksen muoto `{id, chapterId, kind, subject (Tarinakansion merkinnän id tai nimi), text, quote, from, to, located, status, resolved, resolvedIn, createdAt, model, logId}`. Tallennus `chapter.ledger`. Testit samaan tapaan kuin `findings.js`.
  - Ankkurointi ja uudelleenankkurointi käyttävät samoja funktioita kuin havainnot (`anchorQuote`, `reanchorAll`).
  - Poiminta `src/services/ai/ledgerPass.js`: rooli analyysi, luku 6 000 merkin erissä, vastaus riveinä kuten Tarkistuksessa (`LAJI:`, `KUKA:`, `LAINAUS:`, `KIRJAUS:`), ei JSONia. Kehote kieltää kirjaamasta mitään, mille ei ole lainausta.
  - Näkymä `src/components/LedgerPanel.js` Tarinakansion rinnalle: luvun kirjaukset lajeittain, Vahvista, Muokkaa, Hylkää ja Vahvista kaikki. Napsautus hyppää lainaukseen.
  - `StoryContinuityTracker` ja `project.continuity` jäävät pois käytöstä askeleessa P8, eikä niitä siirretä (ne sisältävät vain nimiosumia).
  - Luku, jossa on Ei tekoälylle -merkintä, ei lähde poimintaan. Sen kirjaukset tehdään käsin.
- **Työmäärä:** L. **Vaikutus:** korkea pitkässä käsikirjoituksessa, pieni lyhyessä (tutkimuksessa ero näkyi vasta pitkissä tarinoissa).
- **Riskit:** poiminnan laatu suomeksi on mittaamatta (P0). Vahvistaminen on työtä: jos luvusta tulee 40 kirjausta, kukaan ei käy niitä läpi. Siksi kehote rajaa poiminnan asioihin, jotka voivat myöhemmin joutua ristiriitaan, ja enimmäismäärä erää kohti on pieni.
- **Valmis, kun:** yhden oman lukusi kirjaukset on poimittu, vahvistettu ja tallennettu, ne säilyvät tallennuksen ja avauksen yli, ja tekstin muokkaus merkitsee oikeat kirjaukset muuttuneiksi.

### P5 Jatkuvuustarkistus kirjaa vasten ja avoimet lupaukset (M–L, 4–6 pv)

- **Mitä:**
  - Jatkuvuustarkistus vertaa luvun tekstiä aiempien lukujen vahvistettuihin kirjauksiin. Havainto näyttää kaksi kohtaa: lainauksen tästä luvusta ja kirjauksen lainauksen aiemmasta luvusta. Kumpaankin voi hypätä.
  - Mukaan valitaan kirjaukset niistä hahmoista ja paikoista, jotka luvussa mainitaan, sekä kaikki aikakirjaukset. Tiivistelmät jäävät taustaksi, mutta havainto ei voi nojata pelkkään tiivistelmään.
  - Avoimet lupaukset -lista näyttää ilman mallia kaikki lupaukset, joita ei ole merkitty lunastetuiksi, ja luvun, jossa ne annettiin.
  - Kontekstin kokoaja saa kaksi uutta osaa: mainittujen hahmojen viimeisin vahvistettu tila ja avoimet lupaukset. Ne näkyvät Mitä malli näkee -rivillä, ja ne voi jättää pois.
- **Miksi:** vertailu poimittuihin faktoihin kahdella lainauksella on ConStory-Benchin tarkistimen rakenne. Pelkkä "etsi ristiriidat" pitkästä tekstistä ei tutkimuksen mukaan toimi. Hylättyjen juonilankojen määrä kasvoi NSTAgentin kokeissa pituuden mukana, joten avoimet lupaukset kannattaa näyttää erikseen.
- **Miten FAUSTissa:** `buildReviewTask` (`reviewPass.js:170`) saa osan `ledger`. Havainnon viite `ref` saa lajin `ledger` nykyisten `codex` ja `summary` rinnalle (`findings.js:66`). `contextBuilder.js` saa osat `ledgerState` ja `ledgerOpen`, ja pudotusjärjestyksessä ne tulevat tiivistelmien jälkeen, koska ne ovat tarkempia. Aikajanasääntö, joka tuottaa nyt aiheettomia ristiriitoja (tiedossa oleva puute), korvataan aikakirjausten vertailulla.
- **Työmäärä:** M–L. **Vaikutus:** korkea.
- **Riskit:** tahallinen ristiriita (epäluotettava kertoja, käänne) näyttää virheeltä. Havainnon tila Eri mieltä on jo olemassa, ja kirjaukseen voi merkitä "hahmo uskoo näin".
- **Valmis, kun:** P0:n kymmenestä istutetusta ristiriidasta löytyy selvästi useampi kuin tiivistelmiä vasten, ja jokainen havainto avaa molemmat kohdat.

### P6 Voikon perusmuodot Tarinakansioon (S–M, 2–4 pv)

- **Mitä:** kun Voikko on asennettu, maininnat tunnistetaan perusmuodon mukaan, joten Pekan, Pekalle ja Pekkaa osuvat merkintään Pekka ilman aliaksia. Ilman Voikkoa toimii nykyinen tapa.
- **Miksi:** P4 ja P5 valitsevat kirjaukset mainintojen perusteella, joten huomaamatta jäänyt maininta on huomaamatta jäänyt ristiriita. Tämä on avoin päätös 5 loppuraportista, ja suositus on nyt kyllä.
- **Miten FAUSTissa:** `voikko:analyze` ajetaan luvun sanoille yhtenä eränä, ja tulos pidetään muistissa luvun tekstin tiivisteen mukaan. `termMatch.js` saa valinnaisen perusmuototaulun. Vertailu on jo olemassa Kielen työkaluissa (`voikkoCheck.js:201`).
- **Riskit:** Voikko ei tunne keksittyjä nimiä, joten niille jää nykyinen sanan alun vertailu. Prosessi käynnistyy joka kutsulla, joten erä ja välimuisti ovat välttämättömät.
- **Valmis, kun:** testiluvussa taivutetut nimet osuvat ilman aliaksia, eikä kirjoittaminen hidastu.

### P7 Haku perusmuodoilla (S–M, 2–4 pv)

- **Mitä:** Etsi-ikkunaan valinta Kaikki taivutusmuodot. Haku käy kaikki luvut, myös aliluvut. Tulos listaa osumat luvuittain katkelman kanssa.
- **Miksi:** "missä sanoin, että…" on pitkässä käsikirjoituksessa päivittäinen tarve, ja se toimii ilman mallia. Sama hakemisto palvelee myöhemmin avustajaa (P10).
- **Miten FAUSTissa:** P6:n perusmuototaulusta rakennetaan muistissa pidettävä hakemisto (perusmuoto → luku ja kohta). Hakemistoa ei tallenneta projektitiedostoon. `collectSearchResults` (`app.js:1761`) saa uuden tilan.
- **Valmis, kun:** haku sanalla "talo" löytää myös muodot talossa ja taloon kaikista luvuista.

### P8 Kohtausrunko ja Magnum Opus uuteen muotoon (M–L, 6–8 pv)

- **Mitä:**
  - Luvulle tulee Runko: järjestetty lista askelia (yksi virke kukin: mitä tapahtuu). Rungon voi kirjoittaa Luku-välilehdellä ja korttinäkymässä.
  - Magnum Opus kirjoittaa rungosta askel kerrallaan. Jokainen askel tulee omana Tekoälyn luonnos -lohkonaan, jonka hyväksyt, hylkäät tai yrität uudelleen ennen seuraavaa. Malli saa rungon, edeltävän tekstin, tiivistelmät, Tarinakansion ja P5:n tilan sekä avoimet lupaukset.
  - Koko kirjan kirjoitus yhdellä ajolla ja luvun tekstin korvaaminen poistuvat (päätös 3). Samoin vanha Kirjoita tekoälyn kanssa -ikkuna, jonka tilalla on jo Tekoälyn luonnos.
- **Miksi:** runko ennen tekstiä on pitkän tekstin tutkimuksen yhteinen nimittäjä. Pienet, pyydetyt palat ovat sekä hyväksymistutkimusten että omistajuustutkimuksen suositus. Nykyinen Magnum Opus ei saa mallille edes luvun otsikkoa, ja se korvaa tekstin suoraan.
- **Miten FAUSTissa:** kenttä `chapter.beats` (`[{id, text, done}]`). `runWrite` (`quickEdit.js:1138`) saa ohjeekseen askeleen ja pituudeksi kohtauksen osan. Yksi odottava lohko kerrallaan on jo sääntö (`suggestionModel.js:1381`), joten askeleet etenevät jonona. `BatchProcessor`, `HybridWritingFlow`, `RefinementManager`, `StoryContinuityTracker` ja `CostOptimizer` jäävät pois käytöstä.
- **Työmäärä:** M–L. **Vaikutus:** korkea, jos käytät generointia, muuten keskisuuri (vanhat riskipolut poistuvat joka tapauksessa).
- **Riskit:** suomenkielisen proosan laatu on mittaamatta. Proosa-roolin malli jatkaa joskus seuraavan tekstin ohi (loppuraportin päätös 1).
- **Valmis, kun:** yksi luku on kirjoitettu rungosta niin, että jokainen pala on kulkenut hyväksynnän kautta, eikä mikään polku enää korvaa luvun tekstiä suoraan.

### P9 Yksi avustaja uudella reitillä (M–L, 5–8 pv)

- **Mitä:** Liminal Engine ja Keskustelu yhdistetään yhdeksi avustajaksi nimellä Liminal Engine. Se muistaa keskustelun aiemmat vuorot, saa kontekstin kokoajalta luvun tekstin, tiivistelmät, Tarinakansion ja kirjaukset, ja vastaa suoratoistona. Vastauksen saa käsikirjoitukseen vain Tekoälyn luonnoksena tai ehdotuksena valintaan. Uusi Kysyvä tila: avustaja esittää kysymyksiä ja vaihtoehtoja eikä kirjoita tekstiä.
- **Miksi:** nyt kumpikaan keskustelu ei muista edellistä kysymystä eikä tunne Tarinakansiota, ja molemmat voivat kirjoittaa suoraan tekstiin. Marraskuun raportin kohta 5.16. Kysyvä tila vastaa omistajuustutkimuksen suositusta käyttää avustajaa yleisönä eikä kirjoittajana.
- **Miten FAUSTissa:** uusi komponentti `src/components/AssistantPanel.js` `aiClient`in päälle (rooli analyysi keskusteluun, proosa luonnoksiin). Keskusteluhistoria istunnon ajan, ja vanhimmat vuorot tiivistetään, kun budjetti täyttyy. `ClaudeChat` ja `sendAiAssistantMessage` (`app.js:4593`) poistuvat.
- **Valmis, kun:** avustaja vastaa oikein kysymykseen, jonka vastaus on Tarinakansiossa tai kirjauksissa, viittaa edelliseen vuoroon, eikä mikään sen painike muuta tekstiä ilman hyväksyntää.

### P10 Avustaja lukee käsikirjoitusta itse (M–L, 4–7 pv, vain jos P0:n koe 3 onnistuu)

- **Mitä:** avustaja saa neljä lukutyökalua: hae käsikirjoituksesta (P7), lue luku, lue Tarinakansion merkintä ja lue luvun kirjaukset. Kirjoittavia työkaluja on yksi: ehdota muutosta, joka tuottaa ehdotuksen ehdotuskerrokseen. Jokainen luku näkyy käyttölokissa ("Avustaja luki: luku 7").
- **Miksi:** näin avustaja voi vastata koko kirjaa koskevaan kysymykseen lähettämättä koko kirjaa. Sudowrite teki saman toukokuussa 2026, ja NSTAgent käyttää samoja työkaluja. Lyhyt, haettu konteksti on myös kontekstin pituutta koskevan tutkimuksen suositus.
- **Miten FAUSTissa:** `validateRequest` ja `buildParams` (`utils/aiRequest.js:82`, `:182`) päästävät läpi kentät `tools` ja `tool_choice` sekä lohkomuotoiset viestit. Virran käsittely (`:570`) tunnistaa `tool_use`-lohkon. Työkalusilmukka on renderöijässä, enintään kahdeksan kierrosta pyyntöä kohti. Ei tekoälylle -luku ei koskaan palaudu työkalun tuloksena, ja nykyinen vahti `refuseProtected` pysäyttää pyynnön, jos suojattua tekstiä silti olisi mukana. Ominaisuus on mallikohtainen asetus ja oletuksena pois.
- **Riskit:** yhdyskäytävän mallien työkalutuki on tuntematon (P0). Silmukka voi kuluttaa paljon tokeneita, joten kierrosraja ja näkyvä loki ovat pakolliset.
- **Valmis, kun:** avustaja vastaa kysymykseen, jonka vastaus on luvussa, jota ei lähetetty, ja loki näyttää, mitä se luki.

### Kokeilu erikseen: ääninäytteet (S, puoli päivää kokeeseen)

Kirjan asetuksiin kenttä, johon liität kaksi tai kolme parasta omaa kappalettasi. Ne lähtevät proosa- ja muokkausrooleille. Tutkimusnäyttö on ristiriitaista: omistajuus parani, mutta asiantuntijalukijat pitivät esimerkeillä ohjattua tekstiä huonona. Siksi ensin sokkokoe: kymmenen pikamuokkausta näytteiden kanssa ja ilman, ja valitset paremman tietämättä kumpi on kumpi. Rakennetaan vain, jos ero näkyy.

### Järjestys ja riippuvuudet

- P0 ensin. P1 ja P2 eivät riipu siitä.
- P3 riippuu vain nykyisestä Tarkistuksesta.
- P4 tarvitsee P1:n aikaleimat. P5 tarvitsee P4:n.
- P6 parantaa P5:tä, mutta P5 toimii ilman sitä. P7 tarvitsee P6:n.
- P8 tarvitsee P2:n ja hyötyy P5:stä.
- P9 hyötyy P4:stä ja P5:stä. P10 tarvitsee P7:n ja P9:n.

## 5. Mitä ei tehdä

- **Koko kirja yhdellä ajolla.** Mikään tutkimus tai tuote ei näytä, että tulos säilyisi, ja nykyinen toteutus korvaa tekstin suoraan.
- **Itsestään päivittyvä Tarinakansio tai Jatkuvuuskirja.** Poiminta ehdottaa, sinä vahvistat. Automaattisista tarinakansioista on vain valmistajien omia väitteitä.
- **Numeroarvio luvulle.** Sille ei ole mittausta, ja nykyinen numero toistaa kehotteen esimerkin.
- **Lukijapersoonat.** Marraskuun raportin lähteessä palaute oli monisanaista ja epätarkkaa, eikä uutta näyttöä löytynyt.
- **Koko käsikirjoitus kontekstiin.** Ikkuna mitataan, mutta sitä ei täytetä.
- **Mallin hienosäätö omalla tuotannolla.** Se oli tutkimuksessa tehokkain keino oman äänen jäljittelyyn, mutta se ei onnistu yhdyskäytävän kautta, ja se on eri kokoluokan hanke.

## 6. Sinun päätettäväsi

Jokaisessa on oletus, jonka mukaan suunnitelma etenee, jos et sano muuta.

1. **Sanat.** Jatkuvuuskirja, kirjaus, lupaus, Runko ja askel, Kysyvä tila. Oletus: nämä.
2. **Numeroarvio.** Poistetaanko Laatuarvio-numero Pika-arviosta ja lukujen otsikoista? Oletus: poistetaan, vanha arvo näkyy merkinnällä "vanha arvio" seuraavaan tarkistukseen asti.
3. **Magnum Opus siihen asti, kun P8 on valmis.** Piilotetaanko nykyinen (yksi luku ja kaikki luvut), vai korjataanko sen kaksi virhettä ja jätetään käyttöön? Oletus: korjataan virheet, ja Kaikki luvut piilotetaan.
4. **Poiminnan ajankohta.** Vain pyydettäessä, vai tarjotaanko sitä, kun luvun tila vaihtuu valmiiksi? Oletus: vain pyydettäessä, ja valmiiksi merkityn luvun kohdalla näkyy muistutus.
5. **Voikon perusmuodot Tarinakansiossa** (loppuraportin päätös 5). Oletus: käyttöön, kun Voikko on asennettu.
6. **Vanhat toiminnot** (loppuraportin päätös 2). Tämä suunnitelma poistaa askelissa P3, P8 ja P9 vanhat analyysit, Hybrid-ikkunan, toisen keskustelun, kirjoitustilat ja dollarimääräisen kustannusseurannan. Oletus: poistetaan askel kerrallaan, kun korvaaja on käytössä.
7. **Avustajan lukutyökalut.** Oletus: rakennetaan vain, jos P0 näyttää mallien tukevan niitä, ja ne ovat oletuksena pois päältä.

## 7. Epävarmuudet

**Tutkimus**
- Lähteistä luettiin osa suoraan ja osa mallin tekemän tiivistelmän kautta. Luvut ovat suuntaa antavia.
- Lähes kaikki mittaukset koskevat englantia ja mallin itse kirjoittamaa tekstiä. Ihmisen kirjoittaman suomenkielisen romaanin kirjauksista tai ristiriidoista ei ole yhtään mittausta. P0 on tämän suunnitelman ainoa vastaus siihen.
- Useat tutkimukset ovat pieniä tai vertaisarvioimattomia (myötäilykartoitus, tyylin jäljittely, NSTAgent). ConStory-Benchin ja NSTAgentin omat arviointimallit ovat epätarkkoja, minkä kirjoittajat itse toteavat.
- NSTAgentin ero liukuvaan tiivistelmään näkyi vasta 100 000 sanan tarinoissa. Alle 20 000 sanan käsikirjoituksessa P4 ja P5 tuskin maksavat itseään takaisin.

**Koodi**
- Luvun 3 kohdat on luettu, ei ajettu. Magnum Opuksen virheet ja Pika-arvion kehote on luettu kahdesti. Haun ja vanhojen analyysien alilukuvika on päätelmä koodista.
- Rivinumerot ovat commitista `2eb19d2`.
- Voikon nopeus eräajona koko luvulle on mittaamatta.

**Yhdyskäytävä ja mallit**
- Työkalukutsujen tuki Cherry Studion kautta on tuntematon.
- Mallin todellinen ikkuna on yhä mittaamatta (loppuraportin kohta 7). Oletus on 32 000 tokenia.
- Suomenkielisen proosan laatua yhdyskäytävän malleilla ei ole mitattu. FIN-bench-v2 (joulukuu 2025) on olemassa, mutta siitä ei löytynyt tuloksia näille malleille eikä proosan laadulle.

## 8. Lähteet

**Tutkimus**
- Text-to-Text Automatic Story Generation: A Survey (EACL 2026): https://aclanthology.org/2026.eacl-srw.39.pdf
- Scaling Long-Form Story Generation via Narrative State Tracking (NSTAgent): https://arxiv.org/abs/2609.35759
- Generating Long-form Story Using Dynamic Hierarchical Outlining with Memory-Enhancement (DOME, NAACL 2025): https://arxiv.org/abs/2412.13575
- Planning Beyond Text: Graph-based Reasoning for Complex Narrative Generation (PLOTTER): https://arxiv.org/html/2604.21253
- Lost in Stories: Consistency Bugs in Long Story Generation by LLMs (ConStory-Bench): https://arxiv.org/html/2603.05890v1
- Finding Flawed Fictions: Evaluating Complex Reasoning in Language Models via Plot Hole Detection: https://arxiv.org/abs/2504.11900
- LitBench: A Benchmark and Dataset for Reliable Evaluation of Creative Writing: https://arxiv.org/abs/2507.00769
- Lighting Up or Dimming Down? Exploring Dark Patterns of LLMs in Co-Creativity: https://arxiv.org/html/2604.04735
- Context Rot (Chroma): https://trychroma.com/research/context-rot
- Context Length Alone Hurts LLM Performance Despite Perfect Retrieval: https://arxiv.org/html/2510.05381v1
- Who Owns the Text? Design Patterns for Preserving Authorship in AI-Assisted Writing: https://arxiv.org/html/2601.10236v1
- Incentives shape how humans co-create with generative AI: https://arxiv.org/html/2604.03529v1
- Readers Prefer Outputs of AI Trained on Copyrighted Books over Expert Human Writers: https://arxiv.org/html/2510.13939v3
- FIN-bench-v2: https://arxiv.org/abs/2512.13330v1

**Tuotteet**
- Sudowrite, muutosloki 12.5.2026 (Chat ja Feedback): https://feedback.sudowrite.com/changelog/your-personal-writing-partner-has-arrived
- Novarrium, vertailu (valmistajan oma sivu): https://novarrium.com/blog/best-ai-writing-tool-novels-2026
- Inkfluence (valmistajan oma sivu): https://www.inkfluenceai.com/ai-novel-writer

**FAUSTin omat dokumentit**
- `docs/TEKOALYTUTKIMUS_2026-11.md` (kohdat 4.13, 4.17, 5.8, 5.10, 5.11 ja 5.16 ovat tämän suunnitelman pohja)
- `docs/YHDYSKAYTAVA_2026-11.md`
- `.claude-tyotila/LOPPURAPORTTI.md` (avoimet päätökset 1, 2, 5 ja 10 sekä testattava kohta 7)
