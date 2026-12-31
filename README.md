# Memester

Een Nederlandstalig multiplayer tijdlijnspel over internetmemes. Eén laptop host het spel, spelers gebruiken hun eigen telefoon.

## Draaien

Installeer Node.js 22 of hoger. Voer in de projectmap `npm ci` en daarna `npm start` uit. Open op de laptop `http://localhost:3000` voor een test in aparte browserprofielen of vensters.

Voor een spel met telefoons op hetzelfde netwerk open je op de hostlaptop de website via het lokale IP-adres van de laptop, bijvoorbeeld `http://192.168.1.42:3000`. De QR-code neemt het adres uit de browser over. De telefoons moeten dat adres kunnen bereiken.

Voor online spelen draai je het Node-proces op een webhost die `npm ci`, `npm start` en de omgevingsvariabele `PORT` ondersteunt. Gebruik één serverinstantie. Kamers worden in het geheugen bijgehouden en vervallen na een herstart of zes uur zonder activiteit.

## Spelen

1. De host kiest twee tot zes teams en maakt een lobby.
2. Spelers openen de lobby via de QR-code of typen de lobbycode van vijf tekens in. Ze vullen hun naam in en kiezen een team.
3. Start zodra elk team minstens twee spelers heeft. Elk team begint met 2010, 2015 en één herlegtoken.
4. Teams spelen om de beurt. Per team wisselt het type beurt steeds af: meme bekijken, tekenen, meme bekijken, tekenen enzovoort.
   - **Meme bekijken:** bekijk de meme direct op het hoofdscherm en plaats hem zonder het jaartal te zien. In deze ronde verschijnt geen meme-QR-code.
   - **Tekenen:** één teamgenoot kiest **Ik ga tekenen** en bekijkt de meme privé, eventueel via de QR-code. Zodra de tekenaar klaarstaat, drukt die op **Begin tekenen**. De host ziet direct een grote, gesynchroniseerde 30-secondenklok. De meme verdwijnt en de tekenaar tekent op papier. Na 30 seconden wordt de tijdlijn voor de radende teamgenoten vrijgegeven. Zij raden hardop welke meme het is en plaatsen de kaart; de tekenaar mag niet plaatsen.
5. Het actieve team kiest een vakje en klikt op **Lock kaart**. Tijdens zeven seconden mogen andere teams met een herlegtoken een vrij vakje claimen. Iedere plaatsing blijft zichtbaar in de eigen teamkleur.
6. Het team op de juiste plek krijgt de kaart in zijn eigen tijdlijn. Bij een goede herlegging krijgt dat team ook zijn token terug. Bij gelijke jaartallen zijn alle vakjes vóór, tussen en na kaarten met dat jaar geldig. Als meerdere teams goed liggen, wint de eerste geldige plaatsing (het actieve team heeft voorrang als het goed ligt); alle juiste herlegpogingen krijgen hun token terug.
7. Het eerste team met tien kaarten op zijn tijdlijn wint, inclusief de twee startkaarten. Ook een geslaagde herlegging kan de winnende kaart opleveren. Na de onthulling opent de host de eindstand.

## Google Sheets

Stel de omgevingsvariabele `MEMESTER_SHEET_URL` in op de CSV-exportlink van het Memester-tabblad. Gebruik de vorm `https://docs.google.com/spreadsheets/d/<spreadsheet-id>/export?format=csv&gid=<tab-id>`. Google Sheets moet de export zonder aanmelding kunnen lezen (linktoegang als lezer volstaat). Bewaar de echte link alleen in de serverconfiguratie, niet in de openbare repository. Geef onbekenden geen schrijfrechten.

Bij iedere nieuwe spelstart wordt de actuele spreadsheet geladen. De kolommen **Meme**, **Oorspronkelijk jaar** en **Directe medialink** moeten aanwezig blijven. Toevoegingen, verwijderingen en wijzigingen gelden bij het volgende spel; lopende spellen houden hun eigen stapel. YouTube Shorts, gewone YouTube-links en directe afbeeldingslinks worden ondersteund.

Bij een tijdelijke netwerk- of exportfout gebruikt de server de laatste geldige lijst (ook na een herstart, als de cache op schijf beschikbaar is). Alleen als er nog geen cache bestaat, is `spreadsheet-memes.json` de meegeleverde spreadsheetkopie. Een geldige lege spreadsheet wordt niet vervangen door oude memes. Pas als de hele stapel op is, worden niet-gewonnen memes opnieuw geschud. Beide rondes gebruiken directe YouTube-video's of afbeeldingen. Kaarten zonder directe media en dubbele clips worden niet getrokken. De QR-code is alleen beschikbaar tijdens de tekenronde, privé tijdens de voorbereiding en voor iedereen bij de onthulling. Externe links moeten bereikbaar zijn; afspelen en laden hangt af van de bron.
