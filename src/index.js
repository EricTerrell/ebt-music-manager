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

const path = require('path');
const fs = require('fs');

const {ipcRenderer} = require('electron');
const remote = require('@electron/remote');
const {dialog} = remote;

const Tabulator = require('tabulator-tables');

const StringLiterals = require('./lib/stringLiterals');
const ScanForMetadata = require('./lib/scanForMetadata');
const DataTableUtils = require('./lib/dataTableUtils');
const Constants = require('./lib/constants');
const Metadata = require('./lib/metadata');
const WindowUtils = require('./lib/windowUtils');
const Cancel = require('./lib/cancel');
const Sync = require('./lib/sync');
const DeleteUtils = require('./lib/deleteUtils');
const ErrorHandler = require('./lib/errorHandler');
const PlaylistCreator = require('./lib/playlistCreator');
const Files = require('./lib/files');
const ProgressMessage = require('./lib/progressMessage');
const Filter = require('./lib/filter');
const VersionChecker = require('./lib/versionChecker');
const FileSystemUtils = require('./lib/fileSystemUtils');
const LogFile = require('./lib/logFile');
const SyncStatus = require('./lib/syncStatus');
const TrackUtils = require('./lib/trackUtils');

let syncStatus = SyncStatus.getDefault();

const scanButton = document.querySelector('#scan');

const saveTracksEditsButton = document.querySelector('#save-tracks-edits');
const undoTracksEditsButton = document.querySelector('#undo-tracks-edits');

const savePlaylistEditsButton = document.querySelector('#save-playlists-edits');
const undoPlaylistEditsButton = document.querySelector('#undo-playlists-edits');

const syncButton = document.querySelector('#sync-target-folder');

const editingHeader = document.querySelector('#editing-header');

let tracksTable = undefined;

let tracksTableBuilt = false;

let tracksTableEntireColumnsUpdated = {};

let hierarchyTable = undefined;

let metadata = undefined;

let trackPrefix = undefined;

let oldSourceAndTargetFolders = {
    sourceFolderPath: undefined,
    targetFolderPath: undefined
};

const radioButtonPlaylists = document.querySelector('#radio_button_playlists');
const radioButtonAlbums = document.querySelector('#radio_button_albums');
const radioButtonTracks = document.querySelector('#radio_button_tracks');

const reorderTracksButton = document.querySelector('#reorder-tracks');
const deleteTrackReferencesButton = document.querySelector('#delete-track-references');
const deleteTracksButton = document.querySelector('#delete-tracks');
const selectAllTracksButton = document.querySelector('#select-all-tracks');
const unselectAllTracksButton = document.querySelector('#unselect-all-tracks');
const logFileButton = document.querySelector('#log-file');

const syncAllPlaylistsAlbumsButton = document.querySelector('#sync-all-playlists-albums');
const syncNoPlaylistsAlbumsButton = document.querySelector('#sync-no-playlists-albums');

const syncAllTracksButton = document.querySelector('#sync-all-tracks');
const syncNoTracksButton = document.querySelector('#sync-no-tracks');

const editTrackTitlesButton = document.querySelector('#edit-track-titles');

let logFile = undefined;

wireUpUI();

function wireUpUI() {
    updateWindowTitle();

    setupLogFile(false);

    syncStatus = SyncStatus.load();

    logFileButton.addEventListener(StringLiterals.CLICK, displayLogFile);

    const filterCheckbox = document.querySelector('#filter-checkbox');
    const filterCaseInsensitive = document.querySelector('#filter-case-insensitive');
    const filterFieldName = document.querySelector('#filter-field-name');
    const filterOperation = document.querySelector('#filter-operation');
    const filterText = document.querySelector('#filter-text');

    // When filter settings are changed, update UI asynchronously (so that user's typing is not disrupted).
    const update = () => {
        const timerID = setTimeout(async () => {
            clearTimeout(timerID);

            updateUIForFilterSettings();
        });
    };

    filterCheckbox.addEventListener(StringLiterals.CHANGE, update);
    filterCaseInsensitive.addEventListener(StringLiterals.CHANGE, update);
    filterText.addEventListener(StringLiterals.KEYDOWN, update);
    filterFieldName.addEventListener(StringLiterals.CHANGE, update);
    filterOperation.addEventListener(StringLiterals.CHANGE, update);

    ipcRenderer.on(StringLiterals.NOTIFY_SETTINGS_CHANGED, () => {
        console.info('index.js: settings changed');

        setupLogFile(true);

        updateWindowTitle();

        const settings = Files.getSettings();

        if ((oldSourceAndTargetFolders.sourceFolderPath !== settings.sourceFolder ||
                oldSourceAndTargetFolders.targetFolderPath !== settings.targetFolder)
            && fs.existsSync(settings.targetFolder)) {
            console.log('reload because source and/or target folder has changed');

            oldSourceAndTargetFolders.sourceFolderPath = settings.sourceFolder;
            oldSourceAndTargetFolders.targetFolderPath = settings.targetFolder;

            syncStatus = SyncStatus.load();
            loadCachedMetadata();
        }
    });

    ipcRenderer.on(StringLiterals.UPSERT_PLAYLIST, (event, data) => {
        console.log(`index.js received "ADDED_PLAYLIST" (${data})`);

        ScanForMetadata.upsertPlaylist(data, metadata);

        refresh(getSelectedHierarchyRowData());
    });

    ipcRenderer.on(StringLiterals.SEARCH_AND_REPLACE, (event, data) => {
        let updatedData = tracksTable.getData();

        let changesMade = false;

        const regex_flags = data.match_case ? "g" : "gi";
        let regex = new RegExp(RegExp.escape(data.find_text), regex_flags);

        for (let i = 0; i < updatedData.length; i++) {
            let title = updatedData[i].title.replace(regex, data.replace_text);

            if (title !== updatedData[i].title) {
                updatedData[i].title = title;
                updatedData[i].changed = true;

                changesMade = true;
            }
        }

        if (changesMade) {
            tracksTable.updateData(updatedData);
            saveTracksEditsButton.disabled = false;
            undoTracksEditsButton.disabled = false;
        }
    });

    const itemCount = document.querySelector('#hierarchy-item-count');
    const tracksCount = document.querySelector('#tracks-count');

    const settingsButton = document.querySelector('#settings');

    function launchSettingsUI() {
        const settingsUIWindow = WindowUtils.createWindow('settings_ui', true);
        remote.require("@electron/remote/main").enable(settingsUIWindow.webContents);
    }

    settingsButton.addEventListener(StringLiterals.CLICK, () => {
        launchSettingsUI();
    });

    const addToPlaylistButton = document.querySelector('#add-to-playlist');

    addToPlaylistButton.addEventListener(StringLiterals.CLICK, async () => {
        const selectedTracks = tracksTable.searchData('selected', '=', true);

        ipcRenderer.invoke(StringLiterals.ADD_TO_PLAYLIST_UI, {
            'playlists': Object.keys(metadata.playlists),
            'tracks': selectedTracks,
            'defaultPlaylistName': getSelectedHierarchyRowData() !== undefined ?
                getSelectedHierarchyRowData().displayName : StringLiterals.EMPTY_STRING,
            metadata
        }).then();
    });

    editTrackTitlesButton.addEventListener(StringLiterals.CLICK, () => {
        ipcRenderer.invoke(StringLiterals.EDIT_TRACK_TITLES, {
            'search_text': trackPrefix
        }).then();
    });

    const playButton = document.querySelector('#play');

    playButton.addEventListener(StringLiterals.CLICK, () => {
        let selectedTrack = StringLiterals.EMPTY_STRING;

        const selectedRows = tracksTable.getSelectedRows();

        if (selectedRows.length === 1) {
            selectedTrack = selectedRows[0].getData().name;
        }

        ipcRenderer.invoke(StringLiterals.PLAY_UI, {
            'tracks': tracksTable.getData(),
            selectedTrack,
            metadata
        }).then();
    });

    deleteTracksButton.addEventListener(StringLiterals.CLICK, async () => {
        const options = {
            type: StringLiterals.DIALOG_QUESTION,
            title: 'Delete Tracks',
            message: `Delete selected tracks?`,
            buttons: Constants.YES_NO_CANCEL,
            defaultId: 0,
            cancelId: 2,
            icon: './resources/question_mark.png'
        };

        const selectedTracks = tracksTable.searchData('selected', '=', true);

        dialog.showMessageBox(remote.getCurrentWindow(), options)
            .then(response => {
                if (response.response === 0) {
                    deleteSelectedTracks(selectedTracks);

                    refresh(getSelectedHierarchyRowData(), true, StringLiterals.UPDATING_DISPLAY);
                }
            });
    });

    deleteTrackReferencesButton.addEventListener(StringLiterals.CLICK, async () => {
        const options = {
            type: StringLiterals.DIALOG_QUESTION,
            title: 'Delete Track References',
            message: `Delete references to selected tracks in playlist?`,
            buttons: Constants.YES_NO_CANCEL,
            defaultId: 0,
            cancelId: 2,
            icon: './resources/question_mark.png'
        };

        const selectedTracks = tracksTable.searchData('selected', '=', true);

        dialog.showMessageBox(remote.getCurrentWindow(), options)
            .then(response => {
                if (response.response === 0) {
                    deleteSelectedTrackReferences(selectedTracks);

                    refresh(getSelectedHierarchyRowData(), true, StringLiterals.UPDATING_DISPLAY);
                }
            });
    });

    radioButtonPlaylists.addEventListener(StringLiterals.CLICK, () => {
        updateTables();
    });

    radioButtonAlbums.addEventListener(StringLiterals.CLICK, () => {
        disableSaveAndUndoButtons();

        updateTables();
    });

    radioButtonTracks.addEventListener(StringLiterals.CLICK, () => {
        disableSaveAndUndoButtons();

        updateTables();
    });

    reorderTracksButton.addEventListener(StringLiterals.CLICK, () => {
        reorderTracks();
    });

    scanButton.addEventListener(StringLiterals.CLICK, async () => {
        scan();

        updateUIForFilterSettings();
        disableSaveAndUndoButtons();
    });

    saveTracksEditsButton.addEventListener(StringLiterals.CLICK, async () => {
        busy(true, 'Saving changes');

        const timerID = setTimeout(async () => {
            function finish() {
                clearTimeout(timerID);

                refresh(getSelectedHierarchyRowData(), false);

                busy(false);
            }

            saveChanges().then(() => {
                finish();

                saveTracksEditsButton.disabled = true;
                undoTracksEditsButton.disabled = true;
                reorderTracksButton.disabled = true;
                deleteTrackReferencesButton.disabled = true;
                deleteTracksButton.disabled = true;
            }, reason => {
                finish();

                console.error(`saveChanges interrupted reason: ${reason}`);
            });
        });
    });

    undoTracksEditsButton.addEventListener(StringLiterals.CLICK, () => {
        if (getSelectedItemType() === StringLiterals.ITEM_TYPE_TRACKS) {
            loadTable({ 'type': StringLiterals.TYPE_ALL_TRACKS });
        } else {
            loadTable(getSelectedHierarchyRowData());
        }

        undoTracksEditsButton.disabled = true;
        saveTracksEditsButton.disabled = true;
    });

    selectAllTracksButton.addEventListener(StringLiterals.CLICK, async () => {
        await updateTracksSelection(true);

        checkTrackSelection();
    });

    unselectAllTracksButton.addEventListener(StringLiterals.CLICK, async () => {
        await updateTracksSelection(false);

        checkTrackSelection();
    });

    savePlaylistEditsButton.addEventListener(StringLiterals.CLICK, async () => {
        savePlaylistChanges();

        savePlaylistEditsButton.disabled = true;
        undoPlaylistEditsButton.disabled = true;
    });

    undoPlaylistEditsButton.addEventListener(StringLiterals.CLICK, async () => {
        updateTables(getSelectedItemType(), getSelectedHierarchyRowData());

        savePlaylistEditsButton.disabled = true;
        undoPlaylistEditsButton.disabled = true;
    });

    syncButton.addEventListener(StringLiterals.CLICK, () => {
        if (filterCheckbox.checked) {
            const options = {
                type: StringLiterals.DIALOG_ERROR,
                title: 'Sync',
                message: 'Cannot sync with filter active. Clear Filter checkbox.',
                buttons: Constants.OK
            };

            dialog.showMessageBox(remote.getCurrentWindow(), options).then();

            return;
        }

        const settings = Files.getSettings();

        if (settings.sourceFolder === undefined || settings.targetFolder === undefined ||
            settings.bitRate === undefined || settings.ffmpegPath === undefined ||
            settings.concurrency === undefined ||
            !fs.existsSync(settings.sourceFolder) || !fs.existsSync(settings.targetFolder) ||
            !fs.existsSync(settings.ffmpegPath)) {
            const options = {
                type: StringLiterals.DIALOG_INFO,
                title: 'Specify Settings',
                message: 'All settings must be specified in order to transcode',
                buttons: Constants.OK,
                defaultId: 0,
                cancelId: 2
            };

            dialog.showMessageBox(remote.getCurrentWindow(), options)
                .then(() => {
                    launchSettingsUI();
                });
        } else {
            busy(true, 'Syncing Target Folder');

            SyncStatus.deleteObsoleteData(syncStatus, metadata);

            const timerID = setTimeout(async () => {
                const sync = new Sync(settings.sourceFolder, settings.targetFolder, syncStatus);

                sync
                    .sync(metadata !== undefined ? metadata.audioFilePathToMetadata : undefined)
                    .then(updatedMetadata => {
                        clearTimeout(timerID);

                        console.log('Sync.sync completed successfully');

                        metadata = updatedMetadata;

                        updateTables();
                        updateUIForFilterSettings();

                        processingComplete();
                    }, reason => {
                        clearTimeout(timerID);
                        console.error(`Sync.sync interrupted reason: ${reason}`);

                        busy(false);

                        sync.cleanup();

                        if (reason.toString() !== (new Error(StringLiterals.USER_CANCELLED)).toString()) {
                            ErrorHandler.displayError(reason);
                        }
                    });
            });
        }
    });

    function updateTables(selectedItemType = getSelectedItemType(), selectedHierarchyRowData = undefined) {
        console.log(`updateTables ${selectedItemType}`);

        let tableData = [];

        if (metadata !== undefined) {
            tableData = DataTableUtils.toTableData(metadata, selectedItemType, syncStatus, Filter.getFilterSettings(filterCheckbox, filterFieldName, filterOperation, filterText, filterCaseInsensitive, false));
        }

        const editor = selectedItemType === StringLiterals.ITEM_TYPE_PLAYLISTS ?
            StringLiterals.GRID_EDITOR_INPUT : undefined;

        const columns = [
            {title: 'Name', field: 'displayName', responsive: 0, editor: editor, cellEdited: playlistCellEdited,
                validator: [
                    {
                        type: validFilename
                    }
                ]},
            {title: 'FullName', field: 'name', 'visible': false},
        ];

        if (selectedItemType === StringLiterals.ITEM_TYPE_PLAYLISTS ||
            selectedItemType === StringLiterals.ITEM_TYPE_ALBUMS) {

            if (selectedItemType === StringLiterals.ITEM_TYPE_PLAYLISTS) {
                columns.push(
                    {
                        formatter: printIconDelete, headerSort: false, width: 30, cellClick: function (e, cell) {
                            deletePlaylist(e, cell);
                        }
                    }
                );

                const changed =
                    {
                        title: "Changed",
                        field: "changed",
                        width: 100,
                        responsive: 0,
                        'frozen': true,
                        formatter: "tickCross",
                        formatterParams: {
                            'allowEmpty': true
                        }
                    };

                columns.unshift(changed);
            }

            const sync = {
                title: "Sync", field: "sync", width: 100, responsive: 0, 'frozen': true, editor: "tickCross",
                cellEdited: syncStatusChanged, formatter: "tickCross",
                formatterParams: {
                    'allowEmpty': false
                },
                editorParams: {
                    'tristate': false
                }
            };

            columns.unshift(sync);
        }

        if (hierarchyTable === undefined) {
            hierarchyTable = new Tabulator("#hierarchy-grid", {
                initialSort: [ { column: 'displayName', dir: StringLiterals.GRID_SORT_ASCENDING } ],
                'index': 'name',
                'data': tableData,
                'dataTree': false,
                'layout': 'fitColumns',
                'selectableRows': 1,
                'headerVisible': true,
                'columns': columns
            });

            hierarchyTable.on(StringLiterals.ROW_SELECTED, function(row) {
                loadTable(row.getData());
            });

            hierarchyTable.on(StringLiterals.ROW_DESELECTED, function(row) {
                editingHeader.textContent = tracksCount.innerHTML = StringLiterals.EMPTY_STRING;

                tracksTable.clearData();
                checkTrackSelection();
            });
        } else {
            hierarchyTable.clearData();
            hierarchyTable.setColumns(columns);
            hierarchyTable.setData(tableData);
        }

        syncAllPlaylistsAlbumsButton.disabled = syncNoPlaylistsAlbumsButton.disabled =
            tableData === undefined || tableData.length === 0;

        if (selectedItemType !== StringLiterals.ITEM_TYPE_TRACKS) {
            itemCount.innerHTML = `(${tableData.length.toLocaleString()} items)`;
        }

        if (selectedHierarchyRowData !== undefined) {
            const searchRows = hierarchyTable.searchRows("name", "=", selectedHierarchyRowData.name);

            if (searchRows.length === 1) {
                hierarchyTable.scrollToRow(searchRows[0], 'top', false);
                hierarchyTable.selectRow(searchRows[0].getData().name);
            }
        }

        if (selectedItemType === StringLiterals.ITEM_TYPE_TRACKS) {
            loadTable({ 'type': StringLiterals.TYPE_ALL_TRACKS });
        } else {
            loadTable(selectedHierarchyRowData);
        }

        checkTrackSelection();
    }

    function validFilename(cell, value /*, parameters */) {
        console.log(`validFilename: value: ${value}`);

        return !FileSystemUtils.containsIllegalFileNameCharacters(value);
    }

    function loadTable(rowData = undefined) {
        tracksTableEntireColumnsUpdated = {};

        addToPlaylistButton.disabled = true;
        reorderTracksButton.disabled = true;
        deleteTrackReferencesButton.disabled = true;
        deleteTracksButton.disabled = true;
        editTrackTitlesButton.disabled = true;

        let trackArray = [];

        let editingMessage = StringLiterals.EMPTY_STRING;

        const tableColumns = DataTableUtils.getTracksTableColumns(createContextMenu, cellEdited, syncStatusChangedTrack);

        if (rowData === undefined) {
            editingMessage = StringLiterals.EMPTY_STRING;
            trackArray = [];
        } else {
            switch (rowData.type) {
                case StringLiterals.ITEM_TYPE_ALBUMS: {
                    editingMessage = `Editing Album "${rowData.name}":`;
                    trackArray = loadTracks((x) => x.metadata.common.album === rowData.name, Filter.getFilterSettings(filterCheckbox, filterFieldName, filterOperation, filterText, filterCaseInsensitive, true))
                        .sort(DataTableUtils.compareTracks);

                    if (trackArray.length !== 0) {
                        trackPrefix = TrackUtils.prefix(trackArray);
                        editTrackTitlesButton.disabled = false;
                    } else {
                        trackPrefix = undefined;
                        editTrackTitlesButton.disabled = true;
                    }
                }
                    break;

                case StringLiterals.ITEM_TYPE_PLAYLISTS: {
                    editingMessage = `Editing Playlist "${rowData.name}":`;

                    trackArray = metadata.playlists[rowData.name]
                        .map(p => ({
                            'audioFilePath': p.audioFilePath,
                            'metadata': metadata.audioFilePathToMetadata[p.audioFilePath]
                        }));
                }
                    break;

                case StringLiterals.TYPE_ALL_TRACKS: {
                    editingMessage = `Editing All Tracks:`;

                    trackArray = loadTracks(() => true, Filter.getFilterSettings(filterCheckbox, filterFieldName, filterOperation, filterText, filterCaseInsensitive, false))
                        .sort(DataTableUtils.compareTracks);
                }
                    break;
            }
        }

        const tableData = DataTableUtils.trackArrayToTableData(trackArray, syncStatus[StringLiterals.ITEM_TYPE_TRACKS]);

        if (tracksTable === undefined) {
            tracksTable = new Tabulator('#tracks-grid', {
                initialSort: [ { column: StringLiterals.COLUMN_SEQUENCE, dir: StringLiterals.GRID_SORT_ASCENDING } ],
                'index': 'name',
                'persistenceID': 'tracks-grid',
                'persistenceMode': 'local',
                'persistence': true,
                'layout': 'fitDataTable',
                'movableRows': true,
                'selectableRows': 1,
                'data': tableData,
                'dataTree': false,
                'columns': tableColumns
            });

            tracksTable.on(StringLiterals.ROW_MOVED, function() {
                if (canMoveRows()) {
                    reorderTracksButton.disabled = false;
                }
            });

            tracksTable.on(StringLiterals.TABLE_BUILT, () => {
                tracksTableBuilt = true;
            });
        } else {
            tracksTable.replaceData(tableData);
        }

        if (tracksTableBuilt) {
            if (getSelectedItemType() === StringLiterals.ITEM_TYPE_PLAYLISTS) {
                tracksTable.showColumn(StringLiterals.CHANGE_TRACK_ORDER);
            } else {
                tracksTable.hideColumn(StringLiterals.CHANGE_TRACK_ORDER);
            }
        }

        editingHeader.textContent = trackArray.length > 0 ? editingMessage : StringLiterals.EMPTY_STRING;

        tracksCount.innerHTML = trackArray.length > 0 ?
            `(${trackArray.length.toLocaleString()})` : StringLiterals.EMPTY_STRING;

        if (radioButtonTracks.checked) {
            itemCount.innerHTML = tracksCount.innerHTML;
        }

        selectAllTracksButton.disabled =
            tableData.length === 0 || getSelectedItemType() === StringLiterals.ITEM_TYPE_TRACKS;

        playButton.disabled = selectAllTracksButton.disabled;

        syncAllTracksButton.disabled = syncNoTracksButton.disabled = trackArray.length === 0;
    }

    function createContextMenu(fieldName) {
        return [
            {
                label: `Copy cell value to all rows...`,
                action:function(e, cell){
                    console.log(`context menu clicked :${cell}`);

                    const field = cell.getColumn().getDefinition().field;
                    const value = cell.getValue();
                    const table = cell.getTable();

                    const options = {
                        type: StringLiterals.DIALOG_QUESTION,
                        title: 'Copy Field Value',
                        message: `Copy "${fieldName}" value of "${value}" to all rows?`,
                        buttons: Constants.YES_NO_CANCEL,
                        defaultId: 0,
                        cancelId: 2,
                        icon: './resources/question_mark.png'
                    };

                    dialog.showMessageBox(remote.getCurrentWindow(), options)
                        .then(response => {
                            if (response.response === 0) {
                                tracksTableEntireColumnsUpdated[field] = true;

                                DataTableUtils.copyFieldValueToEntireColumn(field, value, table).then(changes => {
                                    if (changes > 0) {
                                        saveTracksEditsButton.disabled = false;
                                        undoTracksEditsButton.disabled = false;
                                    }
                                });
                            }
                        });
                },
                disabled: function() {
                    return false;
                }
            }];
    }

    function loadTracks(filter, filterSettings) {
        return Filter.filterTracks(metadata, filterSettings).filter(filter);
    }

    function cellEdited(cell) {
        console.log(`cellEdited: name: "${cell._cell.row.data.name}" cell name: "${cell._cell.column.definition.field}" value: "${cell._cell.value}" old value: ${cell._cell.oldValue}`);

        let rowData = cell.getRow().getData();
        const field = cell.getColumn().getField();

        if (field !== 'selected') {
            rowData.changed = true;
        }

        cell.getTable().updateData([rowData]);

        if (rowData.changed) {
            undoTracksEditsButton.disabled = false;
            saveTracksEditsButton.disabled = false;
        }

        checkTrackSelection();
    }

    /**
     * When sync status has changed for a playlist or album, save the changes.
     * @param cell table cell for which the sync status just changed
     */

    function syncStatusChanged(cell) {
        const itemType = getSelectedItemType();

        console.log(`syncStatusChanged: itemType: "${itemType}" name: "${cell._cell.row.data.name}" cell name: "${cell._cell.column.definition.field}" value: "${cell._cell.value}" old value: ${cell._cell.oldValue}`);

        const data = cell.getTable().getData();

        let dictionary = syncStatus[itemType];

        data.map(element => {
            dictionary[element.name] = element.sync === true;
        });

        SyncStatus.save(syncStatus);
    }

    /**
     * When sync status has changed for a track, save the changes.
     * @param cell table cell for which the sync status just changed
     */

    function syncStatusChangedTrack(/* cell */) {
        let dictionary = syncStatus[StringLiterals.ITEM_TYPE_TRACKS];

        tracksTable.getData().map(element => {
            dictionary[element.name] = element.sync === true;
        });

        SyncStatus.save(syncStatus);
    }

    function playlistCellEdited(cell) {
        console.log(`playlistCellEdited: name: "${cell._cell.row.data.name}" cell name: "${cell._cell.column.definition.field}" value: "${cell._cell.value}" old value: ${cell._cell.oldValue}`);

        let rowData = cell.getRow().getData();
        const field = cell.getColumn().getField();

        if (field === 'displayName') {
            if (playlistGridHasChanges()) {
                rowData.changed = true;
            } else {
                rowData.changed = undefined;
            }

            savePlaylistEditsButton.disabled = !rowData.changed;
            undoPlaylistEditsButton.disabled = !rowData.changed;
        }

        cell.getTable().updateData([rowData]);
    }

    function playlistGridHasChanges() {
        for (const editedCell of hierarchyTable.getEditedCells()) {
            if (editedCell._cell.value !== editedCell._cell.initialValue) {
                return true;
            }
        }

        return false;
    }

    function savePlaylistChanges() {
        const oldRowData = getSelectedHierarchyRowData();

        for (const editedCell of hierarchyTable.getEditedCells()) {
            const oldPlaylistPath = editedCell.getData().name;

            const newPlaylistName = `${editedCell.getData().displayName}.${StringLiterals.PLAYLIST_FILE_TYPE}`;

            const newPlaylistPath = path.join(path.dirname(oldPlaylistPath), newPlaylistName);

            console.log(`index.js: savePlaylistChanges oldPlaylistPath: "${oldPlaylistPath}" newPlaylistPath: "${newPlaylistPath}"`);

            try {
                fs.renameSync(oldPlaylistPath, newPlaylistPath);

                ScanForMetadata.renamePlaylist(oldPlaylistPath, newPlaylistPath, metadata);

                if (oldRowData !== undefined && oldRowData.name === oldPlaylistPath) {
                    oldRowData.name = newPlaylistPath;
                }
            } catch (err) {
                ErrorHandler.displayError(err);
            }
        }

        refresh(oldRowData, true, StringLiterals.UPDATING_DISPLAY);
    }

    function checkTrackSelection() {
        let selectedCount = 0;
        let rowCount = 0;

        for (const rowData of tracksTable.getData()) {
            if (rowData.selected) {
                selectedCount++;
            }

            rowCount++;
        }

        const zeroItemsSelected = selectedCount === 0;

        const selectedItemType = getSelectedItemType();

        addToPlaylistButton.disabled = zeroItemsSelected;
        deleteTrackReferencesButton.disabled = zeroItemsSelected || selectedItemType !== StringLiterals.ITEM_TYPE_PLAYLISTS;
        deleteTracksButton.disabled = zeroItemsSelected;

        selectAllTracksButton.disabled = rowCount === 0 || selectedCount === rowCount ||
            selectedItemType === StringLiterals.ITEM_TYPE_TRACKS;
        unselectAllTracksButton.disabled = selectedCount === 0 ||
            selectedItemType === StringLiterals.ITEM_TYPE_TRACKS;

        if (rowCount === 0) {
            playButton.disabled = syncAllTracksButton.disabled = syncNoTracksButton.disabled =
                editTrackTitlesButton.disabled = saveTracksEditsButton.disabled =
                    undoTracksEditsButton.disabled = true;
        }
    }

    async function saveChanges() {
        Cancel.reset();

        const updatedFiles = {};

        for (const editedCell of DataTableUtils.getEditedCells(tracksTable, tracksTableEntireColumnsUpdated)) {
            Cancel.checkForCancellation();

            const data = editedCell.getData();
            const field = editedCell.getField();
            const audioFilePath = data.name;
            const value = editedCell.getValue();

            updatedFiles[audioFilePath] = true;

            ProgressMessage.send(`Changing ${field} to "${value}" in file "${data.name}"`);

            const updates = DataTableUtils.getUpdatesForField(field, value);

            if (updates !== undefined) {
                for (const update of updates) {
                    await Metadata.write(audioFilePath, update);
                }
            }
        }

        // Now update cached metadata with all changes.
        for (const filePath of Object.keys(updatedFiles)) {
            console.log(`filePath: "${filePath}"`);

            metadata.audioFilePathToMetadata[filePath] = await ScanForMetadata.retrieveMetadata(filePath);
        }

        if (getSelectedItemType() === StringLiterals.ITEM_TYPE_PLAYLISTS) {
            savePlaylist();
        }

        const settings = Files.getSettings();
        ScanForMetadata.writeMetadata(metadata, settings.targetFolder);
    }

    function savePlaylist() {
        const playlist = hierarchyTable.getSelectedRows()[0].getData().name;
        console.log(`savePlaylist playlist: ${playlist}`);

        // Update metadata
        const tracks = tracksTable
            .getData()
            .sort((a, b) => a.playlistPosition - b.playlistPosition)
            .map(row => ({
                    'name': row.name
                }
            ));

        metadata.playlists[playlist] = tracks;

        // Save the playlist
        PlaylistCreator.write(playlist, tracks);
    }

    function refresh(selectedHierarchyRowData = undefined, displayBusy = true, message = undefined) {
        try {
            if (displayBusy) {
                busy(true, message);
            }

            const settings = Files.getSettings();

            metadata = ScanForMetadata.buildScanResults(metadata.playlistFilePaths, metadata.audioFilePathToMetadata,
                settings.sourceFolder, settings.targetFolder);

            ScanForMetadata.writeMetadata(metadata, settings.targetFolder);

            updateTables(getSelectedItemType(), selectedHierarchyRowData);

            scanButton.disabled = false;
        } catch (err) {
            ErrorHandler.displayError(err);
        } finally {
            if (displayBusy) {
                busy(false);
            }
        }
    }

    function busy(displayDialog, message = StringLiterals.EMPTY_STRING) {
        ipcRenderer.invoke(StringLiterals.BUSY, {
            displayDialog,
            message
        }).then();
    }

    function processingComplete() {
        ipcRenderer.invoke(StringLiterals.PROCESSING_COMPLETE).then();
    }

    function getSelectedItemType() {
        return document.querySelector("input[name=rbgroup]:checked").value;
    }

    function getSelectedHierarchyRowData() {
        return hierarchyTable !== undefined && hierarchyTable.getSelectedRows().length === 1 ?
            hierarchyTable.getSelectedRows()[0].getData() : undefined;
    }

    async function updateTracksSelection(selected) {
        const updatedData = tracksTable
            .getData()
            .filter(rowData => rowData.selected !== selected)
            .map(rowData => {
                rowData.selected = selected;

                return rowData;
            });

        await tracksTable.updateData(updatedData);
    }

    function loadCachedMetadata() {
        try {
            busy(true, StringLiterals.LOADING_CACHED_METADATA);

            ipcRenderer.invoke(StringLiterals.BUSY_DIALOG_CONFIGURE, { noCancel: true }).then();

            const settings = Files.getSettings();
            metadata = ScanForMetadata.readMetadata(settings.targetFolder);

            if (metadata && metadata.sourceFolderPath !== settings.sourceFolder) {
                metadata = undefined;
            }

            if (metadata !== undefined) {
                updateTables();
            } else {
                itemCount.innerHTML = '(0 items)';

                tracksCount.innerHTML = StringLiterals.EMPTY_STRING;

                if (hierarchyTable !== undefined) {
                    hierarchyTable.clearData();
                }

                if (tracksTable !== undefined) {
                    tracksTable.clearData();
                }
            }
        } catch (err) {
            console.error(err);

            ErrorHandler.displayError(err);
        } finally {
            busy(false);
        }
    }

    function deletePlaylist(e, cell) {
        const playlistPath = cell.getRow().getData().name;
        const playlistName = path.basename(playlistPath);

        const options = {
            type: StringLiterals.DIALOG_QUESTION,
            title: 'Delete Playlist',
            message: `Delete Playlist "${playlistName}"?`,
            buttons: Constants.YES_NO_CANCEL,
            defaultId: 0,
            cancelId: 2,
            icon: './resources/question_mark.png'
        };

        dialog.showMessageBox(remote.getCurrentWindow(), options)
            .then(response => {
                if (response.response === 0) {
                    try {
                        DeleteUtils.deletePlaylist(playlistPath, metadata);
                    } catch (err) {
                        ErrorHandler.displayError(err);
                    }

                    refresh(undefined, true, StringLiterals.UPDATING_DISPLAY);
                }
            });
    }

    function reorderTracks() {
        let sequenceNumber = 1;

        const itemType = getSelectedItemType();

        const updatedData = [];

        for (const row of DataTableUtils.getRowsInDisplayedOrder(tracksTable)) {
            const data = row.getData();

            if (itemType === StringLiterals.ITEM_TYPE_ALBUMS) {
                data.trackNumber = sequenceNumber++;
                data.changed = true;

                updatedData.push(data);
            } else if (itemType === StringLiterals.ITEM_TYPE_PLAYLISTS) {
                data.playlistPosition = sequenceNumber++;
                data.changed = true;

                updatedData.push(data);
            }
        }

        tracksTable.updateData(updatedData);

        reorderTracksButton.disabled = true;
        undoTracksEditsButton.disabled = false;
        saveTracksEditsButton.disabled = false;
    }

    function canMoveRows() {
        const selectedItemType = getSelectedItemType();

        let canMoveRows = tracksTable !== undefined && tracksTable.getRows().length > 1 &&
            (selectedItemType === StringLiterals.ITEM_TYPE_PLAYLISTS ||
                selectedItemType === StringLiterals.ITEM_TYPE_ALBUMS);

        // Cannot move rows if the grid is album tracks, and there are multiple disc numbers.
        if (canMoveRows && selectedItemType === StringLiterals.ITEM_TYPE_ALBUMS) {
            const discNumbers = {};

            for (const row of tracksTable.getRows()) {
                const data = row.getData();

                discNumbers[`${data.discNumber}`] = true;
            }

            canMoveRows = Object.keys(discNumbers).length === 1;
        }

        return canMoveRows;
    }

    function checkSettings() {
        const settings = Files.getSettings();

        console.log(`checkSettings: settings: "${JSON.stringify(settings.sourceFolder)}"`);
        console.log(`checkSettings: settings.sourceFolder: "${settings.sourceFolder}"`);
        console.log(`checkSettings: settings.targetFolder: "${settings.targetFolder}"`);

        if (settings.sourceFolder === undefined || settings.targetFolder === undefined ||
            !fs.existsSync(settings.sourceFolder) || !fs.existsSync(settings.targetFolder)) {

            const options = {
                type: StringLiterals.DIALOG_INFO,
                title: 'Specify Settings',
                message: 'Source and/or Target Folders not specified or do not exist',
                buttons: Constants.OK,
                defaultId: 0,
                cancelId: 2
            };

            dialog.showMessageBox(remote.getCurrentWindow(), options)
                .then(() => {
                    launchSettingsUI();
                });
        } else {
            syncStatus = SyncStatus.load();
            loadCachedMetadata();
        }
    }

    function checkVersion() {
        if (Files.getSettings().checkForUpdates && needToCheckVersion()) {
            VersionChecker.checkVersion();
        }
    }

    function disableSaveAndUndoButtons() {
        saveTracksEditsButton.disabled = true;
        undoTracksEditsButton.disabled = true;

        savePlaylistEditsButton.disabled = true;
        undoPlaylistEditsButton.disabled = true;
    }

    const licenseTermsData = Files.getLicenseTerms();

    if (!licenseTermsData.userAccepted) {
        const licenseTermsWindow = WindowUtils.createWindow('license_terms', true);

        // https://github.com/electron/remote/pull/72#issuecomment-924933800
        remote.require("@electron/remote/main").enable(licenseTermsWindow.webContents)

        licenseTermsWindow.on(StringLiterals.CLOSED, () => {
            const licenseTerms = Files.getLicenseTerms();
            console.log(`licenseTerms ${licenseTerms}`);

            const accepted = Files.getLicenseTerms().userAccepted;

            console.log(`accepted ${accepted}`);

            if (accepted) {
                ipcRenderer.invoke(StringLiterals.ACCEPT_LICENSE_TERMS).then();
            } else {
                ipcRenderer.invoke(StringLiterals.REJECT_LICENSE_TERMS).then();
            }

            checkSettings();
            checkVersion();
        })
    } else {
        checkSettings();
        checkVersion();
    }

    function scan() {
        const selectedItemType = getSelectedItemType();
        const selectedHierarchyRowData = getSelectedHierarchyRowData();

        busy(true, 'Scanning audio files and playlists, extracting metadata');

        editingHeader.textContent = StringLiterals.EMPTY_STRING;

        // Run the rest of the scan later so that Scan button is visibly disabled immediately.
        const timerID = setTimeout(() => {
            function finish() {
                clearTimeout(timerID);

                updateTables(selectedItemType, selectedHierarchyRowData);

                busy(false);
            }

            const settings = Files.getSettings();

            const cachedAudioFileMetadata = metadata !== undefined ? metadata.audioFilePathToMetadata : undefined;

            ScanForMetadata.scan(settings.sourceFolder, settings.targetFolder, cachedAudioFileMetadata).then(result => {
                metadata = result;

                ScanForMetadata.writeMetadata(metadata, settings.targetFolder);

                finish();
            }, reason => {
                console.error(reason);

                finish();
            });
        });
    }

    function printIconDelete() {
        return "<img src='./resources/trash.svg'/>";
    }

    function deleteSelectedTracks(selectedTracks) {
        console.log(`selectedTracks: ${JSON.stringify(selectedTracks)}`);

        Object.entries(selectedTracks)
            .forEach(([, value]) => {
                try {
                    DeleteUtils.deleteTrack(value.name, metadata);
                } catch(err) {
                    ErrorHandler.displayError(err);
                }
            });
    }

    function deleteSelectedTrackReferences(selectedTrackReferences) {
        console.log(`selectedTrackReferences: ${JSON.stringify(selectedTrackReferences)}`);

        Object.entries(selectedTrackReferences)
            .forEach(([, value]) => {
                try {
                    ScanForMetadata.deleteTrackReferences(value.name, metadata);
                } catch(err) {
                    ErrorHandler.displayError(err);
                }
            });
    }

    function updateUIForFilterSettings() {
        updateTables(getSelectedItemType());
    }

    function needToCheckVersion() {
        const settings = Files.getSettings();

        console.info(`needToCheckVersion: settings: ${JSON.stringify(settings)}`);

        if (settings.lastVersionCheck === undefined) {
            return true;
        }

        const lastVersionCheck = new Date(settings.lastVersionCheck).getTime();
        const now = new Date().getTime();

        const elapsedTimeDays = (now - lastVersionCheck) / (1000 * 60 * 60 * 24);

        const result = elapsedTimeDays >= Constants.VERSION_CHECK_INTERVAL_DAYS;

        console.info(`needToCheckVersion: lastVersionCheck: ${lastVersionCheck} now: ${now} elapsedTimeDays: ${elapsedTimeDays} result: ${result}`);

        return result;
    }

    function setupLogFile(append) {
        console.log('index.js: setupLogFile');

        const settings = Files.getSettings();

        console.log(`settings: ${JSON.stringify(settings)}`);

        if (settings.targetFolder !== undefined && fs.existsSync(settings.targetFolder)) {
            const logFilePath = path.join(settings.targetFolder, StringLiterals.LOG_FILENAME);
            logFile = new LogFile(logFilePath, append);
        }
    }

    function displayLogFile() {
        WindowUtils.createWindow('log_file', true);
    }

    function updateTableSyncStatus(sync, table, itemType = getSelectedItemType()) {
        try {
            busy(true, 'Updating');

            ipcRenderer.invoke(StringLiterals.BUSY_DIALOG_CONFIGURE, { noCancel: true }).then();

            const updatedData = table
                .getData()
                .filter(rowData => rowData.sync !== sync)
                .map(rowData => {
                    rowData.sync = sync;

                    syncStatus[itemType][rowData.name] = sync;

                    return rowData;
                });

            table.updateData(updatedData);
            SyncStatus.save(syncStatus);
        } finally {
            busy(false);
        }
    }

    syncAllPlaylistsAlbumsButton.addEventListener(StringLiterals.CLICK, () => {
        if (!warnSyncWithFilter()) {
            updateTableSyncStatus(true, hierarchyTable);
        }
    });

    syncNoPlaylistsAlbumsButton.addEventListener(StringLiterals.CLICK, () => {
        if (!warnSyncWithFilter()) {
            updateTableSyncStatus(false, hierarchyTable);
        }
    });

    syncAllTracksButton.addEventListener(StringLiterals.CLICK, () => {
        if (!warnSyncWithFilter()) {
            updateTableSyncStatus(true, tracksTable, StringLiterals.ITEM_TYPE_TRACKS);
        }
    });

    syncNoTracksButton.addEventListener(StringLiterals.CLICK, () => {
        if (!warnSyncWithFilter()) {
            updateTableSyncStatus(false, tracksTable, StringLiterals.ITEM_TYPE_TRACKS);
        }
    });

    function warnSyncWithFilter() {
        if (filterCheckbox.checked) {
            const options = {
                type: StringLiterals.DIALOG_ERROR,
                title: 'Sync',
                message: 'Cannot change sync selections with filter active. Clear Filter checkbox.',
                buttons: Constants.OK
            };

            dialog.showMessageBox(remote.getCurrentWindow(), options).then();
        }

        return filterCheckbox.checked;
    }

    function updateWindowTitle() {
        const settings = Files.getSettings();

        const suffix = settings.targetFolder !== undefined ?
            ` - ${settings.targetFolder}` : StringLiterals.EMPTY_STRING;

        remote.getCurrentWindow().title = `${StringLiterals.APP_NAME}${suffix}`;
    }
}