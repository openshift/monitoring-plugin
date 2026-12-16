/* eslint-disable no-console */
/* eslint-disable no-undef */
/* eslint-disable @typescript-eslint/no-require-imports */

const fs = require('fs');
const path = require('path');
const { i18nextToPo } = require('i18next-conv');
const minimist = require('minimist');
const { countPoFile } = require('./validate-po-output');
const { localeDirFor, LANGUAGE_CODE_PATTERN } = require('./check-pending-translations');

// -f builds filesystem paths below, so "/" or ".." must be rejected up front.
const NAMESPACE_PATTERN = /^[A-Za-z0-9_-]+$/;

function removeValues(i18nFile, filePath) {
  const file = require(i18nFile);

  const updatedFile = {};

  const keys = Object.keys(file);

  for (let i = 0; i < keys.length; i++) {
    updatedFile[keys[i]] = '';
  }

  fs.writeFileSync(filePath, JSON.stringify(updatedFile, null, 2));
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

async function processFile(fileName, language) {
  let tmpFile;
  let tmpOutputPath;

  const i18nFile = path.join(__dirname, `./../locales/en/${fileName}.json`);
  const outputDir = path.join(__dirname, `./../po-files/${language}`);
  const outputPath = path.join(outputDir, `${path.basename(fileName)}.po`);

  try {
    if (!fs.existsSync(i18nFile)) {
      console.warn(`i18n file does not exist: ${i18nFile}`);
      return;
    }

    fs.mkdirSync(path.join(__dirname, './../locales/tmp'), { recursive: true });
    tmpFile = path.join(__dirname, `./../locales/tmp/${fileName}.json`);

    removeValues(i18nFile, tmpFile);
    consolidateWithExistingTranslations(tmpFile, fileName, language);

    fs.mkdirSync(outputDir, { recursive: true });
    const poContent = await i18nextToPo(language, fs.readFileSync(tmpFile), {
      language,
      foldLength: 0,
      ctxSeparator: '~',
    });

    tmpOutputPath = path.join(
      outputDir,
      `.${path.basename(fileName)}.po.tmp-${process.pid}-${Date.now()}`,
    );
    fs.writeFileSync(tmpOutputPath, poContent);

    countPoFile(tmpOutputPath);

    fs.renameSync(tmpOutputPath, outputPath);
    tmpOutputPath = undefined;

    console.log(`Created po-files/${language}/${fileName}.po`);
  } catch (err) {
    console.error(`Failed to processFile ${fileName}:`, err);
    process.exitCode = 1;
  } finally {
    if (tmpFile && fs.existsSync(tmpFile)) {
      fs.unlinkSync(tmpFile);
    }
    if (tmpOutputPath && fs.existsSync(tmpOutputPath)) {
      fs.unlinkSync(tmpOutputPath);
    }
  }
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

async function main() {
  if (args.help) {
    console.log("-h: help\n-l: language (i.e. 'ja')\n-f: file name to convert (i.e. 'nav')");
    return;
  }

  const files = Array.isArray(args.files) ? args.files : [args.files].filter(Boolean);

  if (files.length === 0 || !args.language) {
    console.log('Invalid arguments. Use -h for help.');
    process.exitCode = 1;
    return;
  }

  if (!LANGUAGE_CODE_PATTERN.test(args.language)) {
    console.log(`Invalid -l/--language "${args.language}". Use -h for help.`);
    process.exitCode = 1;
    return;
  }

  for (const fileName of files) {
    if (!NAMESPACE_PATTERN.test(fileName)) {
      console.log(`Invalid -f/--files "${fileName}". Use -h for help.`);
      process.exitCode = 1;
      return;
    }
  }

  for (const fileName of files) {
    await processFile(fileName, args.language);
  }
}

main();
