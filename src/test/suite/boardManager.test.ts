/*
 * Project: ESP-IDF VSCode Extension
 * Copyright 2026 Espressif Systems (Shanghai) CO LTD
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *    http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import * as assert from "assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  buildBmgrInvocationArgs,
  customBoardPathArgs,
} from "../../espIdf/boardManager/bmgrArgs";
import {
  manifestDeclaresBoardManager,
  projectProvidesBoardManager,
} from "../../espIdf/boardManager/manifest";
import {
  boardPickDescription,
  parseBoardList,
} from "../../espIdf/boardManager/parseBoardList";
import {
  readBoardManagerDefaultsValue,
  readConfigAssignment,
  resolveIdfTarget,
} from "../../espIdf/boardManager/defaults";
import { cmakeDefinesReplacingTarget } from "../../espIdf/boardManager/cmakeTarget";

suite("board manager", () => {
  suite("parseBoardList", () => {
    test("uses the board name when it is unique and source/name when it is not", () => {
      const output = [
        "Found 3 board(s):",
        "Board Components:",
        " espressif/esp_boards:",
        "  [1] esp32_s3_korvo2_v3",
        "  [2] esp_vocat_1_2",
        "Customer Boards:",
        " custom (components/overlays):",
        "  [3] esp_vocat_1_2",
        "",
      ].join("\n");

      const boards = parseBoardList(output);
      assert.deepStrictEqual(
        boards.map((board) => ({
          index: board.index,
          name: board.name,
          source: board.source,
          selector: board.selector,
        })),
        [
          {
            index: 1,
            name: "esp32_s3_korvo2_v3",
            source: "espressif/esp_boards",
            selector: "esp32_s3_korvo2_v3",
          },
          {
            index: 2,
            name: "esp_vocat_1_2",
            source: "espressif/esp_boards",
            selector: "espressif/esp_boards/esp_vocat_1_2",
          },
          {
            index: 3,
            name: "esp_vocat_1_2",
            source: "custom",
            selector: "custom/esp_vocat_1_2",
          },
        ]
      );
    });

    test("reads board lines that include a log prefix", () => {
      const output = [
        "I (10) board_config_generator: Found 2 board(s):",
        "I (11) board_config_generator: Board Components:",
        "I (12) board_config_generator:  espressif/esp_boards:",
        "I (13) board_config_generator:   [1] esp32_s3_korvo2_v3",
        "INFO:board_config_generator:   [2] esp32_s3_eye",
      ].join("\n");

      const boards = parseBoardList(output);
      assert.deepStrictEqual(
        boards.map((board) => board.selector),
        ["esp32_s3_korvo2_v3", "esp32_s3_eye"]
      );
      assert.strictEqual(boards[1].source, "espressif/esp_boards");
    });

    test("returns no boards when the listing has none", () => {
      assert.deepStrictEqual(
        parseBoardList("Found 0 board(s):\nNo boards found!"),
        []
      );
    });

    test("uses the board directory path when custom roots share a leaf name", () => {
      const output = [
        "Customer Boards:",
        " boards (../col1/boards):",
        "  [46] dup_board",
        " boards (../col2/boards):",
        "  [47] dup_board",
        "",
      ].join("\n");

      const boards = parseBoardList(output);
      assert.deepStrictEqual(
        boards.map((board) => ({
          selector: board.selector,
          description: boardPickDescription(board),
        })),
        [
          {
            selector: "../col1/boards/dup_board",
            description: "boards (../col1/boards)",
          },
          {
            selector: "../col2/boards/dup_board",
            description: "boards (../col2/boards)",
          },
        ]
      );
    });

    test("keeps parentheses inside a custom board path", () => {
      const output = [
        "Customer Boards:",
        " boards (../col1 (copy)/boards):",
        "  [46] dup_board",
        " boards (../col2/boards):",
        "  [47] dup_board",
        "",
      ].join("\n");

      const boards = parseBoardList(output);
      assert.deepStrictEqual(
        boards.map((board) => ({
          location: board.location,
          selector: board.selector,
        })),
        [
          {
            location: "../col1 (copy)/boards",
            selector: "../col1 (copy)/boards/dup_board",
          },
          {
            location: "../col2/boards",
            selector: "../col2/boards/dup_board",
          },
        ]
      );
    });

    test("keeps the source relative parent in a colliding custom board path", () => {
      const output = [
        "Customer Boards:",
        " vendor/esp32 (../col1/vendor):",
        "  [46] dup_board",
        " vendor/esp32 (../col2/vendor):",
        "  [47] dup_board",
        "",
      ].join("\n");

      assert.deepStrictEqual(
        parseBoardList(output).map((board) => board.selector),
        ["../col1/vendor/esp32/dup_board", "../col2/vendor/esp32/dup_board"]
      );
    });

    test("uses the index when the source and board path cannot be joined", () => {
      const output = [
        "Customer Boards:",
        " vendor/esp32 (../col1/other):",
        "  [46] dup_board",
        " vendor/esp32 (../col2/other):",
        "  [47] dup_board",
        "",
      ].join("\n");

      assert.deepStrictEqual(
        parseBoardList(output).map((board) => board.selector),
        ["46", "47"]
      );
    });

    test("uses the index when a repeated source has no path", () => {
      const output = [
        " boards:",
        "  [4] dup_board",
        " boards:",
        "  [5] dup_board",
        "",
      ].join("\n");

      assert.deepStrictEqual(
        parseBoardList(output).map((board) => board.selector),
        ["4", "5"]
      );
    });
  });

  suite("cmakeDefines IDF_TARGET", () => {
    test("replaces a conflicting IDF_TARGET and keeps the other entries", () => {
      assert.deepStrictEqual(
        cmakeDefinesReplacingTarget(
          {
            SDKCONFIG: "sdkconfig.prod",
            IDF_TARGET: "esp32",
            FOO: { value: "OFF", type: "BOOL" },
          },
          "esp32s3"
        ),
        {
          SDKCONFIG: "sdkconfig.prod",
          IDF_TARGET: "esp32s3",
          FOO: { value: "OFF", type: "BOOL" },
        }
      );
    });

    test("keeps a typed IDF_TARGET type and skips a matching chip", () => {
      assert.deepStrictEqual(
        cmakeDefinesReplacingTarget(
          { IDF_TARGET: { value: "esp32", type: "STRING" } },
          "esp32c3"
        ),
        { IDF_TARGET: { value: "esp32c3", type: "STRING" } }
      );
      assert.strictEqual(
        cmakeDefinesReplacingTarget({ IDF_TARGET: "esp32c3" }, "esp32c3"),
        undefined
      );
      assert.strictEqual(
        cmakeDefinesReplacingTarget({ SDKCONFIG: "sdkconfig" }, "esp32c3"),
        undefined
      );
    });
  });

  suite("board manager defaults", () => {
    test("reads the last assignment and ignores comments", () => {
      const content = [
        '# CONFIG_IDF_TARGET="esp32"',
        'CONFIG_IDF_TARGET="esp32"',
        '# BMGR_CONFIG_OVERRIDE by section: CONFIG_IDF_TARGET="esp32"',
        'CONFIG_IDF_TARGET="esp32s3"',
        "CONFIG_ESP_BOARD_NAME='esp32_s3_korvo_2_3'",
      ].join("\n");

      assert.strictEqual(
        readConfigAssignment(content, "CONFIG_IDF_TARGET"),
        "esp32s3"
      );
      assert.strictEqual(
        readConfigAssignment(content, "CONFIG_ESP_BOARD_NAME"),
        "esp32_s3_korvo_2_3"
      );
    });

    test("reads a bare assignment", () => {
      assert.strictEqual(
        readConfigAssignment(
          "CONFIG_IDF_TARGET=esp32c3\n",
          "CONFIG_IDF_TARGET"
        ),
        "esp32c3"
      );
    });

    test("reads values from board_manager.defaults", () => {
      const projectDir = mkdtempSync(join(tmpdir(), "esp-bmgr-defaults-"));
      try {
        const defaultsDir = join(projectDir, "components", "gen_bmgr_codes");
        mkdirSync(defaultsDir, { recursive: true });
        writeFileSync(
          join(defaultsDir, "board_manager.defaults"),
          'CONFIG_IDF_TARGET="esp32c3"\nCONFIG_ESP_BOARD_NAME="esp32_c3_lcdkit"\n'
        );
        assert.strictEqual(
          readBoardManagerDefaultsValue(projectDir, "CONFIG_IDF_TARGET"),
          "esp32c3"
        );
        assert.strictEqual(
          readBoardManagerDefaultsValue(projectDir, "CONFIG_ESP_BOARD_NAME"),
          "esp32_c3_lcdkit"
        );
      } finally {
        rmSync(projectDir, { recursive: true, force: true });
      }
    });

    test("returns an empty string when board_manager.defaults is absent", () => {
      const projectDir = mkdtempSync(join(tmpdir(), "esp-bmgr-defaults-"));
      try {
        assert.strictEqual(
          readBoardManagerDefaultsValue(projectDir, "CONFIG_IDF_TARGET"),
          ""
        );
      } finally {
        rmSync(projectDir, { recursive: true, force: true });
      }
    });

    test("board defaults win only when sdkconfig has no target", () => {
      assert.strictEqual(
        resolveIdfTarget({
          sdkconfigTarget: "",
          boardDefaultsTarget: "esp32c3",
          settingsTarget: "esp32",
        }),
        "esp32c3"
      );
      assert.strictEqual(
        resolveIdfTarget({
          sdkconfigTarget: "",
          boardDefaultsTarget: "esp32s3",
          settingsTarget: "",
        }),
        "esp32s3"
      );
      assert.strictEqual(
        resolveIdfTarget({
          sdkconfigTarget: "esp32",
          boardDefaultsTarget: "esp32c3",
          settingsTarget: "esp32s3",
        }),
        "esp32"
      );
      assert.strictEqual(
        resolveIdfTarget({
          sdkconfigTarget: "",
          boardDefaultsTarget: "",
          settingsTarget: "esp32c6",
        }),
        "esp32c6"
      );
      assert.strictEqual(
        resolveIdfTarget({
          sdkconfigTarget: "",
          boardDefaultsTarget: "",
          settingsTarget: "",
        }),
        "esp32"
      );
    });
  });

  suite("manifestDeclaresBoardManager", () => {
    test("accepts a versioned dependency", () => {
      const manifest = [
        "dependencies:",
        "  espressif/esp_board_manager:",
        '    version: "*"',
        "    require: public",
      ].join("\n");
      assert.strictEqual(manifestDeclaresBoardManager(manifest), true);
    });

    test("accepts a short dependency name", () => {
      const manifest = [
        "dependencies:",
        "  esp_board_manager:",
        "    override_path: ../esp_board_manager",
      ].join("\n");
      assert.strictEqual(manifestDeclaresBoardManager(manifest), true);
    });

    test("accepts an override_path dependency", () => {
      const manifest = [
        "dependencies:",
        "  espressif/esp_board_manager:",
        "    override_path: /tmp/esp_board_manager",
        '    version: "*"',
      ].join("\n");
      assert.strictEqual(manifestDeclaresBoardManager(manifest), true);
    });

    test("rejects a manifest with other dependencies", () => {
      const manifest = [
        "dependencies:",
        "  espressif/esp_boards:",
        '    version: "*"',
      ].join("\n");
      assert.strictEqual(manifestDeclaresBoardManager(manifest), false);
    });

    test("rejects an empty or invalid manifest", () => {
      assert.strictEqual(manifestDeclaresBoardManager(""), false);
      assert.strictEqual(
        manifestDeclaresBoardManager("dependencies: ["),
        false
      );
    });
  });

  suite("projectProvidesBoardManager", () => {
    const projects: string[] = [];

    teardown(() => {
      for (const projectDir of projects.splice(0)) {
        rmSync(projectDir, { recursive: true, force: true });
      }
    });

    function createProject(): string {
      const projectDir = mkdtempSync(join(tmpdir(), "esp-bmgr-"));
      projects.push(projectDir);
      return projectDir;
    }

    function writeText(directory: string, fileName: string, body: string) {
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, fileName), body);
    }

    test("accepts main/idf_component.yaml", () => {
      const projectDir = createProject();
      writeText(
        join(projectDir, "main"),
        "idf_component.yaml",
        [
          "dependencies:",
          "  espressif/esp_board_manager:",
          '    version: "*"',
        ].join("\n")
      );
      assert.strictEqual(projectProvidesBoardManager(projectDir), true);
    });

    test("accepts a component manifest that uses override_path", () => {
      const projectDir = createProject();
      writeText(
        join(projectDir, "components", "adapter"),
        "idf_component.yml",
        [
          "dependencies:",
          "  esp_board_manager:",
          "    override_path: ../../esp_board_manager",
        ].join("\n")
      );
      assert.strictEqual(projectProvidesBoardManager(projectDir), true);
    });

    test("accepts a local or managed component directory", () => {
      const local = createProject();
      mkdirSync(join(local, "components", "esp_board_manager"), {
        recursive: true,
      });
      assert.strictEqual(projectProvidesBoardManager(local), true);

      const namespaced = createProject();
      mkdirSync(
        join(namespaced, "components", "espressif__esp_board_manager"),
        {
          recursive: true,
        }
      );
      assert.strictEqual(projectProvidesBoardManager(namespaced), true);

      const managed = createProject();
      mkdirSync(
        join(managed, "managed_components", "espressif__esp_board_manager"),
        { recursive: true }
      );
      assert.strictEqual(projectProvidesBoardManager(managed), true);
    });

    test("detects a board manager name in a cyclic lock file", () => {
      const projectDir = createProject();
      writeText(
        projectDir,
        "dependencies.lock",
        [
          "dependencies:",
          "  loop: &id",
          "    nested: *id",
          "    version: 1.0.0",
          "  espressif/esp_board_manager:",
          '    version: "*"',
          "direct_dependencies:",
          "  - loop",
          "version: 2.0.0",
        ].join("\n")
      );
      assert.strictEqual(projectProvidesBoardManager(projectDir), true);
    });

    test("accepts a transitive lock entry", () => {
      const projectDir = createProject();
      writeText(
        projectDir,
        "dependencies.lock",
        [
          "dependencies:",
          "  espressif/esp_audio_capture_service:",
          "    dependencies:",
          "      - name: espressif/esp_board_manager",
          '        version: "*"',
          "    version: 1.0.0",
          "direct_dependencies:",
          "  - espressif/esp_audio_capture_service",
          "version: 2.0.0",
        ].join("\n")
      );
      assert.strictEqual(projectProvidesBoardManager(projectDir), true);
    });

    test("rejects a project that does not provide the component", () => {
      const projectDir = createProject();
      writeText(
        join(projectDir, "main"),
        "idf_component.yml",
        ["dependencies:", "  espressif/esp_boards:", '    version: "*"'].join(
          "\n"
        )
      );
      writeText(
        join(projectDir, "components", "adapter", "nested"),
        "idf_component.yml",
        [
          "dependencies:",
          "  espressif/esp_board_manager:",
          '    version: "*"',
        ].join("\n")
      );
      writeText(projectDir, "components/esp_board_manager", "not-a-directory");
      assert.strictEqual(projectProvidesBoardManager(projectDir), false);
    });
  });

  suite("buildBmgrInvocationArgs", () => {
    const idfPyPath = "/idf/tools/idf.py";
    const projectDir = "/proj";

    test("lists boards", () => {
      assert.deepStrictEqual(
        buildBmgrInvocationArgs(idfPyPath, projectDir, ["-l"]),
        [idfPyPath, "-C", projectDir, "bmgr", "-l"]
      );
    });

    test("selects a board", () => {
      assert.deepStrictEqual(
        buildBmgrInvocationArgs(idfPyPath, projectDir, ["-b", "esp_vocat_1_2"]),
        [idfPyPath, "-C", projectDir, "bmgr", "-b", "esp_vocat_1_2"]
      );
    });

    test("cleans generated code", () => {
      assert.deepStrictEqual(
        buildBmgrInvocationArgs(idfPyPath, projectDir, ["-x"]),
        [idfPyPath, "-C", projectDir, "bmgr", "-x"]
      );
    });

    test("omits -c when no custom board path is set", () => {
      assert.deepStrictEqual(customBoardPathArgs([]), []);
      assert.deepStrictEqual(customBoardPathArgs([" ", ""]), []);
      assert.deepStrictEqual(
        buildBmgrInvocationArgs(idfPyPath, projectDir, [
          ...customBoardPathArgs([]),
          "-l",
        ]),
        [idfPyPath, "-C", projectDir, "bmgr", "-l"]
      );
    });

    test("passes custom board paths to list and select", () => {
      const paths = customBoardPathArgs(["/boards/a", " /boards/b "]);
      assert.deepStrictEqual(
        buildBmgrInvocationArgs(idfPyPath, projectDir, [...paths, "-l"]),
        [idfPyPath, "-C", projectDir, "bmgr", "-c", "/boards/a;/boards/b", "-l"]
      );
      assert.deepStrictEqual(
        buildBmgrInvocationArgs(idfPyPath, projectDir, [
          ...paths,
          "-b",
          "my_board",
        ]),
        [
          idfPyPath,
          "-C",
          projectDir,
          "bmgr",
          "-c",
          "/boards/a;/boards/b",
          "-b",
          "my_board",
        ]
      );
    });
  });
});
