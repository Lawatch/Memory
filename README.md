# Memory — organiser ses pensées

Un outil web simple pour **vider sa tête, ranger en un clic, comprendre et retenir**, que ce soit pour le boulot ou le perso.
Il n'y a pas de serveur ni d'installation : ce sont des fichiers statiques et les données restent dans ton navigateur.

## La méthode (pourquoi c'est différent de OneNote)

OneNote te demande de choisir *où* écrire avant d'écrire, ce qui crée des pages fourre-tout dans lesquelles on se perd. Memory inverse la logique :

1. **Capturer** : une ligne = une pensée. Tu tapes dans la *Boîte à pensées* sans réfléchir à où ça va.
2. **Ranger** : sous chaque pensée, Memory **suggère le sujet** où la ranger en analysant son contenu. Un clic suffit.
3. **Comprendre** : chaque sujet se structure tout seul en 5 colonnes : *Idées · À retenir · Questions ouvertes · Actions · Décisions*. Il comporte aussi un champ **« En une phrase »** (si tu n'arrives pas à résumer, c'est que tu n'as pas encore compris : regarde tes questions ouvertes). Une **carte mentale** est générée automatiquement à partir de ces colonnes.
4. **Relier** : écris `[[Autre sujet]]` dans une pensée pour créer un lien. Chaque sujet affiche ses sous-sujets, ce à quoi il est relié et où il est mentionné.
5. **Retenir** : les points « À retenir » (`> ...` ou `terme :: définition`) reviennent en **révision espacée** après 1, 3, 7, 16 puis 35 jours.

### Saisie rapide

| Tu tapes | Ça devient |
|---|---|
| `Une phrase` | 💡 Idée |
| `Une phrase qui finit par ?` | ❓ Question ouverte |
| `! Envoyer le devis` (ou « il faut… », « je dois… ») | ✅ Action à cocher |
| `> Point clé` ou `SLA :: taux de disponibilité garanti` | 📌 À retenir (+ révision) |
| `= On part sur AWS` | ⚖️ Décision |
| `[[Projet Atlas]]` | 🔗 Lien vers un sujet (créé s'il n'existe pas) |
| Coller une liste | Une pensée par ligne |

Raccourcis : `Ctrl K` pour rechercher ou ouvrir, `Alt N` pour capturer, `Alt R` pour enregistrer, double-clic pour modifier.
Tu peux aussi glisser une pensée sur un sujet de la barre latérale pour la déplacer, ou dans une autre colonne pour changer son type.

## 🎙 Enregistrer et retranscrire

Le **bouton rouge** (ou `Alt R`) enregistre une conversation dans le sujet ouvert :

- **Pendant l'enregistrement**, une transcription s'affiche en direct (Chrome / Edge). Les passages dont le navigateur n'est pas sûr sont **surlignés**.
- **À la fin**, si une clé API est configurée, l'audio est envoyé à un modèle spécialisé (**GPT-4o Transcribe** d'OpenAI ou **Whisper large-v3** via Groq). Son texte remplace la transcription du navigateur, avec un niveau de confiance nettement plus élevé. Les termes de ton sujet (titre, points à retenir) lui sont transmis comme vocabulaire pour qu'il orthographie correctement ton jargon.
- **« Transformer en pensées »** : tu coches les phrases importantes de la transcription et elles deviennent des pensées typées dans ton sujet.
- Tu peux aussi **importer un fichier audio** (réunion enregistrée sur ton téléphone, etc.).

Pour configurer : **Réglages → Transcription**. Clique sur « OpenAI » ou « Groq », puis colle ta clé API (coût indicatif : environ 0,40 € par heure d'audio chez OpenAI, moins chez Groq). Un enregistrement peut durer jusqu'à environ 1h40, soit la limite de 25 Mo de l'API.

## 🚀 Ouvrir en 2 clics depuis n'importe quel ordinateur

L'app doit être servie en **https** pour que le micro fonctionne. Au choix :

- **Netlify Drop** (le plus simple, gratuit) : va sur https://app.netlify.com/drop, glisse le dossier du projet, tu obtiens une adresse en `https://…netlify.app`. Mets-la en favori.
- **GitHub Pages** : le workflow `.github/workflows/pages.yml` publie automatiquement le site à chaque push sur `main`. Il faut activer *Settings → Pages → Source : GitHub Actions*. Sur un dépôt privé, GitHub Pages nécessite un abonnement payant.

Une fois l'app ouverte dans Chrome ou Edge, l'icône **« Installer »** de la barre d'adresse la transforme en application de bureau.

## 🔄 Retrouver ses données sur un autre ordinateur

Les données sont stockées dans le navigateur. Pour les synchroniser :

1. Crée un jeton sur https://github.com/settings/tokens (type *classic*, seule la case **gist** cochée).
2. Colle-le dans **Réglages → Synchronisation** sur chaque ordinateur.

Memory sauvegarde alors tout dans un **Gist secret** de ton compte et le recharge automatiquement sur les autres machines. Les fichiers audio restent sur l'appareil où ils ont été enregistrés ; leurs transcriptions, elles, sont synchronisées.
Les clés API et le jeton ne sont jamais synchronisés.

Tu peux aussi **exporter** tes données en JSON (sauvegarde complète) ou en Markdown (lisible partout).

## Lancer en local

```bash
python3 -m http.server 8000
```

Puis ouvre http://localhost:8000 (le micro fonctionne aussi sur localhost).
