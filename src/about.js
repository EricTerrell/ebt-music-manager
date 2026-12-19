/*
  EBT Music Manager
  (C) Copyright 2026, Eric Bergman-Terrell

  This file is part of EBT Music Manager.

    EBT Music Manager is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    EBT Music Manager is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with EBT Music Manager.  If not, see <http://www.gnu.org/licenses/>.
*/

const {shell, ipcRenderer} = require("electron");

const pkg = require('./package.json');

const StringLiterals = require('./lib/stringLiterals');
const AppInfo = require('./lib/appInfo');
const WindowUtils = require('./lib/windowUtils');
const DialogBoxUtils = require('./lib/dialogBoxUtils');
const Files = require('./lib/files');

wireUpUI();

function wireUpUI() {
    const licenseTermsButton = document.querySelector('#license_terms');
    const closeButton = document.querySelector('#close');

    document.querySelector('#github').setAttribute(StringLiterals.HREF, pkg.repository.url);
    document.querySelector('#website_link').innerText = pkg.config.websiteUrl;
    document.querySelector('#website_link').setAttribute(StringLiterals.HREF, pkg.config.websiteUrl);

    document.querySelector('#app_and_version').innerText = `${StringLiterals.APP_NAME} version ${AppInfo.getInfo.version}`;

    closeButton.addEventListener(StringLiterals.CLICK, () => {
        window.close();
    });

    DialogBoxUtils.setupLinks();
    DialogBoxUtils.setupEscapeToClose();

    licenseTermsButton.addEventListener(StringLiterals.CLICK, () => {
        const licenseTermsWindow = WindowUtils.createWindow('license_terms', true,() => {licenseTermsButton.disabled = false});

        licenseTermsWindow.webContents.on('destroyed', () => {
            const accepted = Files.getLicenseTerms().userAccepted;
            console.log(`accepted ${accepted}`);

            if (accepted) {
                ipcRenderer.invoke(StringLiterals.ACCEPT_LICENSE_TERMS).then();
            } else {
                ipcRenderer.invoke(StringLiterals.REJECT_LICENSE_TERMS).then();

                window.close();
            }
        })
    });

    document.querySelector('#feedback').addEventListener(StringLiterals.CLICK, () => {
        shell.openExternal(config.submitFeedback).then();
    });

    document.querySelector('#check_for_updates').addEventListener(StringLiterals.CLICK, () => {
        ipcRenderer.invoke(StringLiterals.CHECK_FOR_UPDATES).then();
    });
}
