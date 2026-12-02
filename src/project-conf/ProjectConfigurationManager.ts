import {
  ExtensionContext,
  FileSystemWatcher,
  StatusBarItem,
  window,
  workspace,
  Uri,
  l10n,
  ConfigurationTarget,
  RelativePattern,
} from "vscode";
import { ESP } from "../config";
import { ConfserverProcess } from "../espIdf/menuconfig/confserver/confServerProcess";
import { CommandKeys, commandDictionary } from "../cmdTreeView/cmdStore";
import { createStatusBarItem } from "../statusBar";
import {
  getIdfTargetFromSdkconfig,
  setCCppPropertiesJsonCompileCommands,
} from "../configuration/workspace";
import { Logger } from "../common/logger";
import { getProjectConfigurationElements } from "./presetsReader";
import { createStarterPresetsFile } from "./presetsWriter";
import { migrateLegacyConfiguration } from "./legacy";
import { pathExists } from "fs-extra";
import { configureClangSettings } from "../clang";
import { OpenOCDManager } from "../espIdf/openOcd/openOcdManager";
import { clearAdapterSerial } from "../espIdf/openOcd/adapterSerial";
import { updateOpenOcdAdapterStatusBarItem } from "../statusBar";
import { readParameter } from "../configuration/idf";
import { refreshCurrentIdfConfiguration } from "../common/prepareEnv";
import { existsSync, readFileSync } from "fs";

export function clearSelectedProjectConfiguration(): void {
  if (ESP.ProjectConfiguration.store) {
    const currentSelectedConfig = ESP.ProjectConfiguration.store.get<string>(
      ESP.ProjectConfiguration.SELECTED_CONFIG
    );
    if (currentSelectedConfig) {
      ESP.ProjectConfiguration.store.clear(currentSelectedConfig);
      ESP.ProjectConfiguration.store.clear(
        ESP.ProjectConfiguration.SELECTED_CONFIG
      );
    }
  }
}

export class ProjectConfigurationManager {
  private readonly cmakePresetsFilePath: string;
  private readonly cmakeUserPresetsFilePath: string;
  public static instance: ProjectConfigurationManager | undefined = undefined;
  private configVersions: string[] = [];
  private cmakePresetsWatcher: FileSystemWatcher;
  private cmakeUserPresetsWatcher: FileSystemWatcher;
  private statusBarItems: { [key: string]: StatusBarItem };
  private workspaceUri: Uri;
  private context: ExtensionContext;
  private commandDictionary: any;
  private initPromise: Promise<void>;

  constructor(
    workspaceUri: Uri,
    context: ExtensionContext,
    statusBarItems: { [key: string]: StatusBarItem }
  ) {
    this.workspaceUri = workspaceUri;
    this.context = context;
    this.statusBarItems = statusBarItems;

    this.cmakePresetsFilePath = Uri.joinPath(
      workspaceUri,
      ESP.ProjectConfiguration.PROJECT_CONFIGURATION_FILENAME
    ).fsPath;

    this.cmakeUserPresetsFilePath = Uri.joinPath(
      workspaceUri,
      ESP.ProjectConfiguration.USER_CONFIGURATION_FILENAME
    ).fsPath;

    // Watch both CMakePresets.json and CMakeUserPresets.json
    this.cmakePresetsWatcher = workspace.createFileSystemWatcher(
      new RelativePattern(
        this.workspaceUri,
        ESP.ProjectConfiguration.PROJECT_CONFIGURATION_FILENAME
      ),
      false,
      false,
      false
    );

    this.cmakeUserPresetsWatcher = workspace.createFileSystemWatcher(
      new RelativePattern(
        this.workspaceUri,
        ESP.ProjectConfiguration.USER_CONFIGURATION_FILENAME
      ),
      false,
      false,
      false
    );

    this.registerEventHandlers();
    // Initialize asynchronously and store the promise to prevent race conditions
    this.initPromise = this.initialize();
    ProjectConfigurationManager.instance = this;
    context.subscriptions.push(this);
  }

  private async initialize(): Promise<void> {
    const cmakePresetsExists = existsSync(this.cmakePresetsFilePath);
    const cmakeUserPresetsExists = existsSync(this.cmakeUserPresetsFilePath);

    if (!cmakePresetsExists && !cmakeUserPresetsExists) {
      // Neither CMakePresets.json nor CMakeUserPresets.json exists - check for legacy file
      await this.checkForLegacyFile();
      return;
    }

    try {
      // Use the updated getProjectConfigurationElements function that handles both files
      const projectConfElements = await getProjectConfigurationElements(
        this.workspaceUri,
        false // Don't resolve paths for initialization
      );

      this.configVersions = Object.keys(projectConfElements);

      // Check if the currently selected configuration is valid
      const currentSelectedConfig = ESP.ProjectConfiguration.store.get<string>(
        ESP.ProjectConfiguration.SELECTED_CONFIG
      );

      if (
        currentSelectedConfig &&
        this.configVersions.includes(currentSelectedConfig)
      ) {
        const saveLastProjectConfiguration = readParameter(
          "idf.saveLastProjectConfiguration",
          this.workspaceUri
        );
        if (saveLastProjectConfiguration !== false) {
          await this.updateConfiguration(currentSelectedConfig);
        } else {
          await this.forgetSelectedConfiguration();
          await this.setNoConfigurationSelectedStatus();
        }
      } else if (currentSelectedConfig) {
        // The presets parsed, so the selection really is gone rather than unreadable.
        await this.forgetSelectedConfiguration();
        await this.setNoConfigurationSelectedStatus();
      } else if (this.configVersions.length > 0) {
        // No current selection but configurations exist
        const fileInfo = [];
        if (cmakePresetsExists) fileInfo.push("CMakePresets.json");
        if (cmakeUserPresetsExists) fileInfo.push("CMakeUserPresets.json");

        window.showInformationMessage(
          l10n.t(
            "Loaded {0} project configuration(s) from {1}: {2}. No configuration selected.",
            this.configVersions.length,
            fileInfo.join(" and "),
            this.configVersions.join(", ")
          )
        );
        await this.setNoConfigurationSelectedStatus();
      } else {
        // No configurations found
        Logger.info(
          `Project configuration files loaded but contain no configurations`
        );
        await this.clearConfigurationState();
      }
    } catch (error) {
      const errMsg =
        error instanceof Error
          ? `${l10n.t("Failed to parse project configuration files")}: ${
              error.message
            }`
          : String(error);
      Logger.errorNotify(
        errMsg,
        error as Error,
        "ProjectConfigurationManager initialize"
      );
      await this.suspendConfigurationState();
    }
  }

  private registerEventHandlers(): void {
    // Handle CMakePresets.json file changes
    const cmakePresetsChangeDisposable = this.cmakePresetsWatcher.onDidChange(
      async () => await this.handleConfigFileChange()
    );

    // Handle CMakePresets.json file deletion
    const cmakePresetsDeleteDisposable = this.cmakePresetsWatcher.onDidDelete(
      async () => await this.handleConfigFileDelete()
    );

    // Handle CMakePresets.json file creation
    const cmakePresetsCreateDisposable = this.cmakePresetsWatcher.onDidCreate(
      async () => await this.handleConfigFileCreate()
    );

    // Handle CMakeUserPresets.json file changes
    const cmakeUserPresetsChangeDisposable = this.cmakeUserPresetsWatcher.onDidChange(
      async () => await this.handleConfigFileChange()
    );

    // Handle CMakeUserPresets.json file deletion
    const cmakeUserPresetsDeleteDisposable = this.cmakeUserPresetsWatcher.onDidDelete(
      async () => await this.handleConfigFileDelete()
    );

    // Handle CMakeUserPresets.json file creation
    const cmakeUserPresetsCreateDisposable = this.cmakeUserPresetsWatcher.onDidCreate(
      async () => await this.handleConfigFileCreate()
    );

    this.context.subscriptions.push(
      cmakePresetsChangeDisposable,
      cmakePresetsDeleteDisposable,
      cmakePresetsCreateDisposable,
      cmakeUserPresetsChangeDisposable,
      cmakeUserPresetsDeleteDisposable,
      cmakeUserPresetsCreateDisposable
    );
  }

  private async handleConfigFileChange(): Promise<void> {
    // Wait for initialization to complete before processing file changes
    await this.initPromise;

    try {
      // Use the updated getProjectConfigurationElements function that handles both files
      const projectConfElements = await getProjectConfigurationElements(
        this.workspaceUri,
        false // Don't resolve paths for change handling
      );

      const currentVersions = Object.keys(projectConfElements);

      // Find added versions
      const addedVersions = currentVersions.filter(
        (v) => !this.configVersions.includes(v)
      );

      // Find removed versions
      const removedVersions = this.configVersions.filter(
        (v) => !currentVersions.includes(v)
      );

      if (addedVersions.length > 0) {
        window.showInformationMessage(
          l10n.t("New configurations added: {0}", addedVersions.join(", "))
        );
      }

      if (removedVersions.length > 0) {
        window.showInformationMessage(
          l10n.t("Configurations removed: {0}", removedVersions.join(", "))
        );
      }

      // Update versions for next comparison
      this.configVersions = currentVersions;

      // Get the current selected configuration
      const currentSelectedConfig = ESP.ProjectConfiguration.store.get<string>(
        ESP.ProjectConfiguration.SELECTED_CONFIG
      );

      // Handle the status based on whether current selection is valid
      if (
        currentSelectedConfig &&
        currentVersions.includes(currentSelectedConfig)
      ) {
        // Current selection is still valid
        await this.updateConfiguration(currentSelectedConfig);
      } else if (currentSelectedConfig) {
        // The presets parsed, so the selection really is gone rather than unreadable.
        await this.forgetSelectedConfiguration();
        if (currentVersions.length === 0) {
          await this.clearConfigurationState();
        } else {
          await this.setNoConfigurationSelectedStatus();
        }
      } else {
        // No configuration is selected
        if (currentVersions.length === 0) {
          await this.clearConfigurationState();
        } else {
          await this.setNoConfigurationSelectedStatus();
        }
      }
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      Logger.errorNotify(
        `Error parsing configuration files: ${errMsg}`,
        error as Error,
        "ProjectConfigurationManager handleConfigFileChange"
      );
      await this.suspendConfigurationState();
    }
  }

  private async handleConfigFileDelete(): Promise<void> {
    // Wait for initialization to complete before processing file deletion
    await this.initPromise;

    await this.clearConfigurationState();

    // Optionally notify the user
    Logger.infoNotify(l10n.t("Project configuration file has been deleted."));
  }

  private async handleConfigFileCreate(): Promise<void> {
    // Wait for initialization to complete before processing file creation
    await this.initPromise;

    try {
      // Use the updated getProjectConfigurationElements function that handles both files
      const projectConfElements = await getProjectConfigurationElements(
        this.workspaceUri,
        false // Don't resolve paths for creation handling
      );

      this.configVersions = Object.keys(projectConfElements);

      // If we have versions, check if current selection is valid
      if (this.configVersions.length > 0) {
        const currentSelectedConfig = ESP.ProjectConfiguration.store.get<
          string
        >(ESP.ProjectConfiguration.SELECTED_CONFIG);

        if (
          currentSelectedConfig &&
          this.configVersions.includes(currentSelectedConfig)
        ) {
          // Current selection is valid
          await this.updateConfiguration(currentSelectedConfig);
        } else {
          // No valid selection, show "No Configuration Selected"
          await this.forgetSelectedConfiguration();
          await this.setNoConfigurationSelectedStatus();

          // Notify the user about available configurations
          window.showInformationMessage(
            l10n.t(
              "Project configuration file created with {0} configuration(s). Select one to use.",
              this.configVersions.length
            )
          );
        }
      } else {
        // Empty configuration file
        await this.clearConfigurationState();
      }
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      Logger.errorNotify(
        `Error parsing newly created configuration file: ${errMsg}`,
        error as Error,
        "ProjectConfigurationManager handleConfigFileCreate"
      );
      await this.suspendConfigurationState();
    }
  }

  /**
   * Sets the status bar to indicate no configuration is selected
   */
  private async setNoConfigurationSelectedStatus(): Promise<void> {
    if (this.configVersions.length === 0) {
      await this.clearConfigurationState();
      return;
    }

    const statusBarItemName = l10n.t("No Configuration Selected");
    const statusBarItemTooltip = l10n.t(
      "No project configuration selected. Click to select one"
    );
    const commandToUse = "espIdf.projectConf";

    if (this.statusBarItems["projectConf"]) {
      this.statusBarItems["projectConf"].dispose();
    }

    this.statusBarItems["projectConf"] = createStatusBarItem(
      `$(${
        commandDictionary[CommandKeys.SelectProjectConfiguration].iconId
      }) ${statusBarItemName}`,
      statusBarItemTooltip,
      commandToUse,
      99,
      commandDictionary[CommandKeys.SelectProjectConfiguration].checkboxState
    );
  }

  private async updateConfiguration(configName: string): Promise<void> {
    const previousConfig = ESP.ProjectConfiguration.store.get<string>(
      ESP.ProjectConfiguration.SELECTED_CONFIG
    );
    // Treat selecting a configuration after "no selection" (e.g. after VS Code restart)
    // as a profile switch too, so adapter bindings don't leak across profiles.
    const isSwitchingProfile = previousConfig !== configName;

    if (isSwitchingProfile) {
      // Stop OpenOCD so it can't keep using the previous profile's adapter binding.
      const openOcd = OpenOCDManager.init();
      if (openOcd.isRunning() || openOcd.isStarting()) {
        openOcd.stop();
      }

      // Clear stored adapter serial (extension workspace state).
      clearAdapterSerial(this.workspaceUri);

      // Clear adapter location from settings.json (workspace-folder scope).
      const cfg = workspace.getConfiguration("", this.workspaceUri);
      const extraVars =
        cfg.get<{ [key: string]: any }>("idf.customExtraVars") ?? {};
      if (extraVars["OPENOCD_USB_ADAPTER_LOCATION"]) {
        const nextExtraVars = { ...extraVars };
        delete nextExtraVars["OPENOCD_USB_ADAPTER_LOCATION"];
        await cfg.update(
          "idf.customExtraVars",
          nextExtraVars,
          ConfigurationTarget.WorkspaceFolder
        );
      }

      updateOpenOcdAdapterStatusBarItem(this.workspaceUri);
    }

    // Update the configuration in store
    ESP.ProjectConfiguration.store.set(
      ESP.ProjectConfiguration.SELECTED_CONFIG,
      configName
    );

    // Store the preset with paths resolved, since consumers read it to build command lines
    const resolvedConfig = await getProjectConfigurationElements(
      this.workspaceUri,
      true
    );
    ESP.ProjectConfiguration.store.set(configName, resolvedConfig[configName]);
    await this.refreshIdfEnvironment();

    // Update UI
    if (this.statusBarItems["projectConf"]) {
      this.statusBarItems["projectConf"].dispose();
    }

    this.statusBarItems["projectConf"] = createStatusBarItem(
      `$(${
        commandDictionary[CommandKeys.SelectProjectConfiguration].iconId
      }) ${configName}`,
      commandDictionary[CommandKeys.SelectProjectConfiguration].tooltip,
      CommandKeys.SelectProjectConfiguration,
      99,
      commandDictionary[CommandKeys.SelectProjectConfiguration].checkboxState
    );

    // Update related configurations
    await getIdfTargetFromSdkconfig(
      this.workspaceUri,
      this.statusBarItems["target"]
    );
    await setCCppPropertiesJsonCompileCommands(this.workspaceUri);
    await configureClangSettings(this.workspaceUri);
    ConfserverProcess.dispose();
  }

  /**
   * Method to select a project configuration via command
   */
  public async selectProjectConfiguration(): Promise<void> {
    // Wait for initialization to complete before allowing configuration selection
    await this.initPromise;

    try {
      const projectConfigurations = await getProjectConfigurationElements(
        this.workspaceUri,
        false // Don't resolve paths for display
      );

      if (
        !projectConfigurations ||
        Object.keys(projectConfigurations).length === 0
      ) {
        // Check if we have legacy configurations to migrate
        const legacyFilePath = Uri.joinPath(
          this.workspaceUri,
          "esp_idf_project_configuration.json"
        );

        if (await pathExists(legacyFilePath.fsPath)) {
          // Show migration dialog
          await this.handleLegacyMigrationDialog(legacyFilePath);
          return;
        }

        const createLabel = l10n.t("Create starter presets");
        const emptyOption = await window.showInformationMessage(
          l10n.t(
            "No configure presets found. Create CMakePresets.json with a starter configuration to edit."
          ),
          createLabel
        );

        if (emptyOption === createLabel) {
          await this.createProjectConfiguration();
        }
        return;
      }

      const selectConfigMsg = l10n.t("Select configuration to use:");
      const quickPickItems = Object.entries(projectConfigurations).map(
        ([name, preset]) => {
          return {
            label: preset.displayName || name,
            // --preset and IDF_PRESET take the name, so keep it visible whenever
            // the label shows something else.
            description: preset.displayName ? name : undefined,
            detail: preset.description,
            target: name,
          };
        }
      );

      const option = await window.showQuickPick(quickPickItems, {
        placeHolder: selectConfigMsg,
      });

      if (!option) {
        const noOptionMsg = l10n.t("No option selected.");
        Logger.infoNotify(noOptionMsg);
        return;
      }

      await this.updateConfiguration(option.target);
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      Logger.errorNotify(
        `Error selecting configuration: ${errMsg}`,
        error as Error,
        "ProjectConfigurationManager selectProjectConfiguration"
      );
    }
  }

  /**
   * Checks for legacy esp_idf_project_configuration.json file and shows appropriate status
   */
  private async checkForLegacyFile(): Promise<void> {
    const legacyFilePath = Uri.joinPath(
      this.workspaceUri,
      "esp_idf_project_configuration.json"
    ).fsPath;

    if (existsSync(legacyFilePath)) {
      // Legacy file exists - show status bar with migration option
      this.configVersions = [];

      try {
        const legacyContent = readFileSync(legacyFilePath, "utf-8");
        if (legacyContent && legacyContent.trim() !== "") {
          const legacyData = JSON.parse(legacyContent);
          const legacyConfigNames = Object.keys(legacyData);

          if (legacyConfigNames.length > 0) {
            // Show status bar indicating legacy configurations are available
            this.setLegacyConfigurationStatus(legacyConfigNames);

            // Show migration notification
            this.showLegacyMigrationNotification(legacyConfigNames);
            return;
          }
        }
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error);
        Logger.warn(`Failed to parse legacy configuration file: ${errMsg}`);
      }
    }

    // No configuration files found - clear everything
    await this.clearConfigurationState();
  }

  /**
   * Sets status bar to indicate legacy configurations are available
   */
  private setLegacyConfigurationStatus(legacyConfigNames: string[]): void {
    const statusBarItemName = l10n.t(
      "Legacy Configs ({0})",
      legacyConfigNames.length
    );
    const statusBarItemTooltip = l10n.t(
      "Found legacy project configurations: {0}. Click to migrate to the new CMakePresets.json format.",
      legacyConfigNames.join(", ")
    );
    const commandToUse = "espIdf.projectConf";

    if (this.statusBarItems["projectConf"]) {
      this.statusBarItems["projectConf"].dispose();
    }

    this.statusBarItems["projectConf"] = createStatusBarItem(
      `$(${
        this.commandDictionary[CommandKeys.SelectProjectConfiguration].iconId
      }) ${statusBarItemName}`,
      statusBarItemTooltip,
      commandToUse,
      99,
      this.commandDictionary[CommandKeys.SelectProjectConfiguration]
        .checkboxState
    );
  }

  /**
   * Shows notification about legacy configurations
   */
  private async showLegacyMigrationNotification(
    legacyConfigNames: string[]
  ): Promise<void> {
    const message = l10n.t(
      "Found {0} legacy project configuration(s): {1}. Would you like to migrate them to the new CMakePresets.json format? Your original file will remain unchanged.",
      legacyConfigNames.length,
      legacyConfigNames.join(", ")
    );

    const migrateOption = l10n.t("Migrate Now");
    const laterOption = l10n.t("Later");

    const choice = await window.showInformationMessage(
      message,
      migrateOption,
      laterOption
    );

    if (choice === migrateOption) {
      // Directly perform migration without additional popup
      const legacyFilePath = Uri.joinPath(
        this.workspaceUri,
        "esp_idf_project_configuration.json"
      );
      await this.performMigration(legacyFilePath);
    }
  }

  /**
   * Handles the legacy migration dialog when user clicks on project configuration
   */
  private async handleLegacyMigrationDialog(
    legacyFilePath: Uri
  ): Promise<void> {
    try {
      const legacyContent = readFileSync(legacyFilePath.fsPath, "utf-8");
      const legacyData = JSON.parse(legacyContent);
      const legacyConfigNames = Object.keys(legacyData);

      const message = l10n.t(
        "Found {0} legacy project configuration(s): {1}. Would you like to migrate them to the new CMakePresets.json format?",
        legacyConfigNames.length,
        legacyConfigNames.join(", ")
      );

      const migrateOption = l10n.t("Migrate Now");
      const choice = await window.showInformationMessage(
        message,
        { modal: true },
        migrateOption
      );

      if (choice === migrateOption) {
        await this.performMigration(legacyFilePath);
      }
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      Logger.errorNotify(
        l10n.t("Failed to handle legacy migration: {0}", errMsg),
        error as Error,
        "ProjectConfigurationManager handleLegacyMigrationDialog"
      );
    }
  }

  /**
   * Performs migration after the user confirmed in handleLegacyMigrationDialog.
   */
  private async performMigration(legacyFilePath: Uri): Promise<void> {
    try {
      await migrateLegacyConfiguration(this.workspaceUri, legacyFilePath);

      // After migration, reinitialize to show the new configurations
      await this.initialize();

      window.showInformationMessage(
        l10n.t(
          "Project configurations successfully migrated to CMakePresets.json format!"
        )
      );
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      Logger.errorNotify(
        l10n.t("Failed to migrate project configuration: {0}", errMsg),
        error as Error,
        "ProjectConfigurationManager performMigration"
      );
    }
  }

  /**
   * Seeds CMakePresets.json with presets the user can build with and edit, then
   * opens it. Backs the ESP-IDF: Create Project Configuration command.
   */
  public async createProjectConfiguration(): Promise<void> {
    const fileName = ESP.ProjectConfiguration.PROJECT_CONFIGURATION_FILENAME;
    try {
      const { filePath, outcome } = await createStarterPresetsFile(
        this.workspaceUri
      );

      if (outcome === "unreadable") {
        Logger.warnNotify(
          l10n.t(
            "Could not parse {0}, so no presets were added to it.",
            fileName
          )
        );
      } else if (outcome === "alreadyDefined") {
        window.showInformationMessage(
          l10n.t(
            "{0} already defines configure presets. Add another entry to configurePresets to create one more configuration.",
            fileName
          )
        );
      }

      const doc = await workspace.openTextDocument(filePath);
      await window.showTextDocument(doc);
    } catch (error) {
      Logger.errorNotify(
        l10n.t("Could not open {0}", fileName),
        error as Error,
        "ProjectConfigurationManager createProjectConfiguration"
      );
    }
  }

  /**
   * Clears all configuration state
   */
  private async clearConfigurationState(): Promise<void> {
    this.configVersions = [];
    this.disposeConfigurationStatusBar();
    await this.forgetSelectedConfiguration();
  }

  /**
   * Drops the resolved preset but keeps the selected name, so that a preset the
   * extension cannot read right now is not mistaken for one the user deleted.
   * A duplicate name or a half-saved edit makes the whole file unreadable, and
   * forgetting the name there would force a new selection on every reopen.
   */
  private async suspendConfigurationState(): Promise<void> {
    this.configVersions = [];
    this.disposeConfigurationStatusBar();

    const currentSelectedConfig = ESP.ProjectConfiguration.store.get<string>(
      ESP.ProjectConfiguration.SELECTED_CONFIG
    );
    if (currentSelectedConfig) {
      // Stale overrides would otherwise outlive the status bar entry that reports them.
      ESP.ProjectConfiguration.store.clear(currentSelectedConfig);
      await this.refreshIdfEnvironment();
    }
  }

  private async forgetSelectedConfiguration(): Promise<void> {
    const currentSelectedConfig = ESP.ProjectConfiguration.store.get<string>(
      ESP.ProjectConfiguration.SELECTED_CONFIG
    );
    if (currentSelectedConfig) {
      ESP.ProjectConfiguration.store.clear(currentSelectedConfig);
      ESP.ProjectConfiguration.store.clear(
        ESP.ProjectConfiguration.SELECTED_CONFIG
      );
      await this.refreshIdfEnvironment();
    }
  }

  private async refreshIdfEnvironment(): Promise<void> {
    const workspaceFolder = workspace.getWorkspaceFolder(this.workspaceUri);
    if (!workspaceFolder) {
      return;
    }
    await refreshCurrentIdfConfiguration(workspaceFolder);
  }

  private disposeConfigurationStatusBar(): void {
    if (this.statusBarItems["projectConf"]) {
      this.statusBarItems["projectConf"].dispose();
      delete this.statusBarItems["projectConf"];
    }
  }

  /**
   * Dispose of the file system watchers
   */
  public dispose(): void {
    this.cmakePresetsWatcher.dispose();
    this.cmakeUserPresetsWatcher.dispose();
    ProjectConfigurationManager.instance = undefined;
  }
}
