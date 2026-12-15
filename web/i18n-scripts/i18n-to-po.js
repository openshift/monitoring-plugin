/* eslint-disable no-console */
/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

const fs = require('fs');
const path = require('path');
const { i18nextToPo } = require('i18next-conv');
const minimist = require('minimist');

function save(target) {
  return (result) => {
    fs.writeFileSync(target, result);
  };
}

function removeValues(i18nFile, filePath) {
  const file = require(i18nFile);

  const updatedFile = {};

  const keys = Object.keys(file);

  for (let i = 0; i < keys.length; i++) {
    updatedFile[keys[i]] = '';
  }

  const tmpFile = fs.openSync(filePath, 'w');

  fs.writeFileSync(tmpFile, JSON.stringify(updatedFile, null, 2));
}

// Mirrors memsource-download.sh's zh-cn -> zh handling: Memsource's zh-cn target
// language has no locales/zh-cn/ directory on disk, since i18next doesn't treat it as
// a separate dialect - the existing translations live in locales/zh/ instead.
const MEMSOURCE_TO_LOCALE_DIR = {
  'zh-cn': 'zh',
};

function localeDirFor(memsourceLang) {
  return MEMSOURCE_TO_LOCALE_DIR[memsourceLang] || memsourceLang;
}

function consolidateWithExistingTranslations(filePath, fileName, language) {
  const englishFile = require(filePath);
  const englishKeys = Object.keys(englishFile);
  const existingTranslationsPath = `./../locales/${localeDirFor(language)}/${fileName}.json`;

  if (fs.existsSync(path.join(__dirname, existingTranslationsPath))) {
    const existingTranslationsFile = require(path.join(__dirname, existingTranslationsPath));
    const existingKeys = Object.keys(existingTranslationsFile);
    const matchingKeys = englishKeys.filter((k) => existingKeys.indexOf(k) > -1);

    for (let i = 0; i < matchingKeys.length; i++) {
      englishFile[matchingKeys[i]] = existingTranslationsFile[matchingKeys[i]];
    }

    fs.writeFileSync(filePath, JSON.stringify(englishFile, null, 2));
  }
}

function processFile(fileName, language) {
  let tmpFile;

  const i18nFile = path.join(__dirname, `./../locales/en/${fileName}.json`);

  try {
    if (fs.existsSync(i18nFile)) {
      fs.mkdirSync(path.join(__dirname, './../locales/tmp'), { recursive: true });

      tmpFile = path.join(__dirname, `./../locales/tmp/${fileName}.json`);

      removeValues(i18nFile, tmpFile);
      consolidateWithExistingTranslations(tmpFile, fileName, language);

      fs.mkdirSync(path.join(__dirname, `./../po-files/${language}`), { recursive: true });
      i18nextToPo(language, fs.readFileSync(tmpFile), {
        language,
        foldLength: 0,
        ctxSeparator: '~',
      })
        .then(
          save(
            path.join(__dirname, `./../po-files/${language}/${path.basename(fileName)}.po`),
            language,
          ),
        )
        .catch((e) => console.error(fileName, e));
    } else {
      console.warn(`i18n file does not exist: ${i18nFile}`);
    }
  } catch (err) {
    console.error(`Failed to processFile ${fileName}:`, err);
  } finally {
    if (tmpFile && fs.existsSync(tmpFile)) {
      fs.unlinkSync(tmpFile);
    }
  }
  console.log(`Created po-files/${language}/${fileName}.po`);
}

const options = {
  string: ['language', 'files'],
  boolean: ['help'],
  array: ['files'],
  alias: {
    h: 'help',
    f: 'files',
    l: 'language',
  },
  default: {
    files: [],
  },
};

const args = minimist(process.argv.slice(2), options);

if (args.help) {
  console.log("-h: help\n-l: language (i.e. 'ja')\n-f: file name to convert (i.e. 'nav')");
} else if (args.files && args.language) {
  if (Array.isArray(args.files)) {
    for (let i = 0; i < args.files.length; i++) {
      processFile(args.files[i], args.language);
    }
  } else {
    processFile(args.files, args.language);
  }
} else {
  console.log('Invalid arguments. Use -h for help.');
}
