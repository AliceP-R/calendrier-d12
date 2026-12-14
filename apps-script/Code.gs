// Google Apps Script pour Au Dé 12 : envoie au site les évènements publics des deux agendas
// et la configuration lue dans le Google Sheet « Calendrier d12 - config ».
// Projet « Calendrier Coloré » sur script.google.com (envoyé avec clasp, ou copié-collé ENTIÈREMENT).
// Lecture seule : ce script ne modifie jamais ni les agendas ni le Sheet.
// Les permissions sont fixées en lecture seule dans appsscript.json (oauthScopes).

const JDS_CALENDAR_ID = 'c_b182530e0a332b3e4f20ff0c2308bb5010f8c91130af1b6e6828aa6a15751a6e@group.calendar.google.com';
const JDR_CALENDAR_ID = 'gestionjdr@au-de12paris.com';
const CONFIG_SHEET_ID = '1h5VLpM1BzCOCLynVthGn_mlE1u2_bkUW0KaSSQIEkJ8';

// Le Sheet est relu au plus toutes les 5 minutes
const CONFIG_CACHE_SECONDS = 300;

function doGet(e) {
  const callback = e && e.parameter ? e.parameter.callback : null;
  let data;
  try {
    data = getPublicData();
  } catch (error) {
    Logger.log('Erreur doGet : ' + error);
    data = { error: String(error) };
  }

  const json = JSON.stringify(data);
  // JSONP : le nom de la fonction ne peut contenir que lettres, chiffres, _ $ et .
  if (callback && /^[\w$.]+$/.test(callback)) {
    return ContentService.createTextOutput(callback + '(' + json + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

// Mois en cours et mois suivant
function getPublicData() {
  const config = getConfig();
  const now = new Date();
  const startDate = new Date(now.getFullYear(), now.getMonth(), 1);
  const endDate = new Date(now.getFullYear(), now.getMonth() + 2, 1);

  return {
    jds: getCalendarEvents(JDS_CALENDAR_ID, 'jds', config, startDate, endDate),
    jdr: getCalendarEvents(JDR_CALENDAR_ID, 'jdr', config, startDate, endDate),
    config: config,
    generated: now.toISOString()
  };
}

// ─── Évènements ─────────────────────────────────────────────────────────────

// Ne garde que les évènements publics dont l'étiquette figure dans l'onglet Couleurs :
// les autres (sans couleur, couleur inconnue, privés) ne quittent jamais le serveur.
function getCalendarEvents(calendarId, type, config, startDate, endDate) {
  const couleurs = config.couleurs[type] || {};
  const result = [];
  let pageToken = '';

  do {
    // Service avancé « Calendar » (activé dans le projet) : donne le colorId de chaque évènement.
    // singleEvents=true déplie les évènements récurrents
    let data;
    try {
      data = Calendar.Events.list(calendarId, {
        timeMin: startDate.toISOString(),
        timeMax: endDate.toISOString(),
        singleEvents: true,
        showDeleted: false,
        maxResults: 250,
        pageToken: pageToken || undefined
      });
    } catch (error) {
      throw new Error('Agenda ' + type.toUpperCase() + ' illisible : ' + error.message);
    }

    (data.items || []).forEach(event => {
      const visibility = String(event.visibility || 'default').toLowerCase();
      if (event.status === 'cancelled' || visibility === 'private' || visibility === 'confidential') return;
      if (!event.start || !(event.start.dateTime || event.start.date)) return;
      const colorId = event.colorId ? String(event.colorId) : '';
      if (!couleurs[colorId]) return;

      const isAllDay = !event.start.dateTime;
      const start = new Date(event.start.dateTime || event.start.date);
      const item = {
        title: String(event.summary || ''),
        description: stripInternal(event.description),
        startDate: isAllDay ? event.start.date : formatDate(start),
        startDateTime: start.toISOString(),
        endDateTime: new Date(event.end.dateTime || event.end.date).toISOString(),
        isAllDay: isAllDay,
        location: String(event.location || ''),
        colorId: colorId,
        id: String(event.id)
      };
      // Créneau Ligue déjà pris : la routine Ligue a écrit un bloc [Ligue Ludique] dans la partie interne.
      // Seul ce oui/non quitte le serveur, jamais le contenu du bloc.
      if (couleurs[colorId].salle === 'ligue') {
        item.ligueReservee = /\[\s*Ligue Ludique\s*\]/i.test(internalPart(event.description));
      }
      result.push(item);
    });
    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return result;
}

// Retire tout ce qui suit le marqueur interne (ne doit jamais quitter le serveur). Deux formes reconnues :
//   1. « interne » entouré de tirets, quel que soit le mélange : ---interne---, —interne—, —-interne—-
//      (l'iPhone transforme -- en —), -interne-, avec ou sans espaces ;
//   2. « interne » seul sur sa ligne, avec ou sans deux-points : interne, Interne :, INTERNE.
// Tolère majuscules, balises HTML insérées par Google Agenda et fautes en fin de mot (internet, internes…).
// Un « interne » au milieu d'une phrase ne coupe rien.
const TAGS = '(?:\\s|&nbsp;|<[^>]*>)*';
const MARQUEUR_TIRETS = new RegExp('[-–—]+' + TAGS + 'interne[a-z]*' + TAGS + '[-–—]+', 'i');
const MARQUEUR_LIGNE = new RegExp('(?:^|\\n|<br\\s*/?>|</?(?:p|div)[^>]*>)' + TAGS + 'interne[a-z]*' + TAGS + ':?' + TAGS +
                                  '(?=\\n|<br\\s*/?>|</?(?:p|div)[^>]*>|$)', 'i');

function stripInternal(description) {
  const text = String(description || '');
  const position = internalPosition(text);
  return (position === -1 ? text : text.substring(0, position)).trim();
}

// Partie interne (vide s'il n'y a pas de marqueur) : sert seulement côté serveur
function internalPart(description) {
  const text = String(description || '');
  const position = internalPosition(text);
  return position === -1 ? '' : text.substring(position);
}

function internalPosition(text) {
  const positions = [MARQUEUR_TIRETS, MARQUEUR_LIGNE].map(re => text.search(re)).filter(i => i !== -1);
  return positions.length ? Math.min.apply(null, positions) : -1;
}

function formatDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// ─── Configuration (Google Sheet) ───────────────────────────────────────────

// Sheet relu au plus toutes les 5 minutes. S'il est illisible, on reprend
// la dernière configuration lue avec succès (gardée dans les propriétés du script).
function getConfig() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('config');
  if (cached) return JSON.parse(cached);

  let config;
  try {
    config = readConfigFromSheet();
    saveLastConfig(config);
  } catch (error) {
    Logger.log('⚠️ Sheet illisible, dernière configuration connue utilisée : ' + error);
    config = loadLastConfig();
    if (!config) throw new Error('Configuration illisible et aucune copie de secours : ' + error);
  }
  cache.put('config', JSON.stringify(config), CONFIG_CACHE_SECONDS);
  return config;
}

// Service avancé « Google Sheets » : fonctionne avec la seule permission de lecture
function readConfigFromSheet() {
  const result = Sheets.Spreadsheets.Values.batchGet(CONFIG_SHEET_ID, {
    ranges: ['Couleurs', 'Liens'],
    valueRenderOption: 'UNFORMATTED_VALUE' // cases à cocher → true/false, nombres → nombres
  });
  const [couleursRows, liensRows] = result.valueRanges.map(range => readTable(range.values));
  const couleurs = { jds: {}, jdr: {} };

  couleursRows.forEach(row => {
    const type = String(row['calendrier'] || '').trim().toLowerCase();
    const id = String(row['id'] || '').trim();
    if (!couleurs[type] || !id) return;

    let teinte = String(row['teinte'] || '').trim();
    if (!/^#[0-9a-f]{6}$/i.test(teinte)) {
      Logger.log('⚠️ Teinte invalide pour ' + type.toUpperCase() + ' ' + id + ' : « ' + teinte + ' »');
      teinte = '#6B5646';
    }

    const salle = normalize(row['salle']);
    couleurs[type][id] = {
      nom: String(row['nom'] || '').trim(),
      teinte: teinte,
      // En JDR, une étiquette sans effet précisé bloque la salle
      salle: type === 'jdr' ? (['libre', 'ligue'].indexOf(salle) !== -1 ? salle : 'bloque') : '',
      phrase: String(row['phrase'] || '').trim(),
      // Colonne « Phrase si réservé (Ligue) » : remplace la phrase quand la Ligue a déjà pris le créneau
      phraseReservee: String(row['phrase si reserve'] || '').trim(),
      bouton: readBouton(row)
    };
  });

  const liens = {};
  liensRows.forEach(row => {
    const cle = String(row['cle'] || '').trim().toLowerCase();
    const valeur = String(row['valeur'] || '').trim();
    if (cle && valeur) liens[cle] = valeur;
  });

  return { couleurs: couleurs, liens: liens };
}

// Bouton de la fenêtre de détail : null si pas de texte ou type inconnu
function readBouton(row) {
  const texte = String(row['texte du bouton'] || '').trim();
  const type = normalize(row['type de bouton']);
  if (!texte) return null;
  if (type === 'lien externe') return { type: 'externe', texte: texte };
  if (type !== 'demande') {
    Logger.log('⚠️ Type de bouton inconnu : « ' + row['type de bouton'] + ' »');
    return null;
  }
  return {
    type: 'demande',
    texte: texte,
    objet: String(row['objet du mail'] || '').trim(),
    message: String(row['message'] || '').trim(),
    canaux: ['mail', 'discord', 'instagram', 'meetup', 'vibes'].filter(canal => isTrue(row[canal]))
  };
}

// Lignes d'un onglet sous forme d'objets, repérées par leur en-tête :
// « ID (ne pas toucher) » → id, « Nom (légende) » → nom, « Salle (JDR) » → salle…
// (les cellules vides en fin de ligne ne sont pas renvoyées par l'API)
function readTable(values) {
  values = (values || []).slice();
  const headers = (values.shift() || []).map(normalize);
  return values
    .filter(row => row.some(cell => String(cell).trim() !== ''))
    .map(row => {
      const obj = {};
      headers.forEach((header, i) => { if (header) obj[header] = row[i]; });
      return obj;
    });
}

// Minuscules, sans accents, sans texte entre parenthèses ni espaces superflus
function normalize(value) {
  return String(value === undefined || value === null ? '' : value)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

// Case cochée, VRAI ou TRUE
function isTrue(value) {
  return value === true || ['vrai', 'true', 'oui', 'x'].indexOf(normalize(value)) !== -1;
}

// Copie de secours, découpée en morceaux (une propriété est limitée à 9 Ko)
function saveLastConfig(config) {
  const json = JSON.stringify(config);
  const props = {};
  let count = 0;
  for (let i = 0; i < json.length; i += 2000) props['config_' + count++] = json.substring(i, i + 2000);
  props.config_count = String(count);
  PropertiesService.getScriptProperties().setProperties(props);
}

function loadLastConfig() {
  const props = PropertiesService.getScriptProperties().getProperties();
  const count = parseInt(props.config_count, 10);
  if (!count) return null;
  let json = '';
  for (let i = 0; i < count; i++) json += props['config_' + i] || '';
  try {
    return JSON.parse(json);
  } catch (error) {
    return null;
  }
}

// ─── Tests : à lancer depuis l'éditeur Apps Script (bouton Exécuter) ─────────

// Lit le Sheet, affiche ce qui a été compris et enregistre la copie de secours
function testConfig() {
  const config = readConfigFromSheet();
  saveLastConfig(config);
  CacheService.getScriptCache().remove('config');
  ['jds', 'jdr'].forEach(type => {
    Logger.log('── ' + type.toUpperCase());
    Object.keys(config.couleurs[type]).forEach(id => {
      const c = config.couleurs[type][id];
      Logger.log('  ID ' + id + ' : ' + c.nom + ' ' + c.teinte + (c.salle ? ' | salle : ' + c.salle : '') +
                 ' | bouton : ' + (c.bouton ? c.bouton.texte + ' (' + c.bouton.type + ')' : 'aucun') +
                 (c.bouton && c.bouton.canaux ? ' via ' + c.bouton.canaux.join(', ') : ''));
    });
  });
  Logger.log('── Liens');
  Object.keys(config.liens).forEach(cle => Logger.log('  ' + cle + ' : ' + config.liens[cle]));
  Logger.log('✅ Configuration lue et copie de secours enregistrée');
}

// Affiche les évènements qui seront envoyés au site
function testGetEvents() {
  const data = getPublicData();
  ['jds', 'jdr'].forEach(type => {
    Logger.log('── ' + type.toUpperCase() + ' : ' + data[type].length + ' évènements publics');
    data[type].forEach(e => {
      Logger.log('  ' + e.startDate + ' | ' + e.title + ' | ' + data.config.couleurs[type][e.colorId].nom +
                 (e.ligueReservee === undefined ? '' : e.ligueReservee ? ' | 🔒 réservé par la Ligue' : ' | ⏳ pas encore réservé'));
    });
  });
}

// Donne l'ID d'étiquette (colonne « ID (ne pas toucher) » du Sheet) des évènements dont le titre
// contient ce texte, dans les deux agendas. Changer le texte puis cliquer sur Exécuter.
function testTrouverEtiquette() {
  const TEXTE = 'FERMETURE';
  const now = new Date();
  const timeMin = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
  const timeMax = new Date(now.getFullYear(), now.getMonth() + 2, 1).toISOString();
  [['JDS', JDS_CALENDAR_ID], ['JDR', JDR_CALENDAR_ID]].forEach(([type, id]) => {
    const items = Calendar.Events.list(id, { timeMin: timeMin, timeMax: timeMax, singleEvents: true, q: TEXTE, maxResults: 50 }).items || [];
    if (!items.length) Logger.log(type + ' : aucun évènement contenant « ' + TEXTE + ' »');
    items.forEach(e => Logger.log(type + ' | ' + (e.start.date || e.start.dateTime) + ' | ' + e.summary +
                                  ' | ID étiquette : ' + (e.colorId || 'aucune étiquette')));
  });
}
