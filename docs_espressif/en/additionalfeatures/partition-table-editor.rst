Partition Table Editor
======================

:link_to_translation:`zh_CN:[中文]`

-   Go to ``View`` > ``Command Palette``.
-   Type ``ESP-IDF: Open Partition Table Editor UI`` and select the command.
-   The editor requires an ``sdkconfig`` file. If that file is missing, the command offers to build the project.
-   If ``CONFIG_PARTITION_TABLE_CUSTOM`` is not enabled, the command offers to enable it. The CSV path is ``CONFIG_PARTITION_TABLE_CUSTOM_FILENAME`` in the project directory. To choose that filename, run ``ESP-IDF: SDK Configuration Editor``.

    .. image:: ../../../media/tutorials/partition_table/sdkconfig.png

-   Search for ``partition_table_custom``, select ``Custom Partition Table CSV`` from the ``Partition Table`` dropdown list, and set the filename.

    If you change the filename while the editor is open, close the editor and run ``ESP-IDF: Open Partition Table Editor UI`` again. The open editor saves to the file it opened with.

    .. image:: ../../../media/tutorials/partition_table/partition_table_custom.png

-   If the partition table file does not exist, the command creates an empty file. An existing file is loaded only when the first two lines match the format below:

    .. code-block::

        # ESP-IDF Partition Table
        # Name, Type, SubType, Offset, Size, Flags

-   Once the partition table editor is open, you can edit the partition table as needed. For more information, refer to `ESP-IDF Partition Tables <https://docs.espressif.com/projects/esp-idf/en/latest/esp32/api-guides/partition-tables.html>`_.

    .. image:: ../../../media/tutorials/partition_table/partition_editor.png

-   Once you are satisfied, click ``Save`` to save the changes. This will override the content of the CSV file.

-   The editor reads ``CONFIG_ESPTOOLPY_FLASHSIZE`` and ``CONFIG_PARTITION_TABLE_OFFSET`` from ``sdkconfig`` and draws a flash map. Each block is a partition, the reserved boot region, or free space. The summary shows the flash size, used space, free space, and the partition table offset. If no flash size is found, the editor asks you to build the project or set ``CONFIG_ESPTOOLPY_FLASHSIZE``.

-   Under each partition, the slider and the minus and plus buttons change its size in 4 KB steps (1 KB for a custom non-app partition). ``Reclaim`` takes the free gap immediately after that partition. ``Fit`` grows it into the remaining flash. ``Recommended`` snaps NVS to 12 KB, otadata to 8 KB, phy to 4 KB, coredump to 64 KB, LittleFS to 128 KB, SPIFFS to 192 KB, and FAT to 528 KB. Sizes are saved as ``K`` or ``M`` when the value divides evenly, otherwise as hexadecimal.

-   A blank offset stays blank in the CSV. The map aligns data partitions to 4 KB and app partitions to 64 KB, starting at the partition table offset plus 4 KB. An offset already written in the CSV stays fixed.

-   A preset replaces the open rows until you click ``Save``: single factory app, OTA with SPIFFS, OTA with FAT, or Zigbee ESP-IDF. The Zigbee preset uses ``zb_storage`` and ``zb_fct`` as ``data``/``fat`` partitions of 16 KB and 1 KB. ``Keep equal OTA slots`` (on by default) resizes ``ota_0`` and ``ota_1`` together.

-   Warnings for overlap, a partition that starts before the partition table ends, flash overflow, leftover free space, an OTA app without ``otadata``, OTA without NVS, and ``ota_0`` and ``ota_1`` having different sizes do not block ``Save``. When the layout extends past flash and a standard size from 1 MB to 128 MB can hold it, ``Set flash size to ...`` writes ``CONFIG_ESPTOOLPY_FLASHSIZE``. Field validation still blocks ``Save``. ``Export as CSV in Clipboard`` and ``Import Partitions CSV from Clipboard`` use the editor clipboard.

-   The data subtype dropdown lists ``ota``, ``phy``, ``nvs``, ``nvs_keys``, ``efuse``, ``coredump``, ``fat``, ``spiffs``, and ``littlefs``. Choose ``custom`` to enter a type from ``0x40`` to ``0xFE`` and a subtype from ``0x00`` to ``0xFE``. Flags can be ``encrypted`` and ``readonly``. When both are set, they are saved as ``encrypted:readonly``.

-   Now you can click ``Select Flash Method``, ``Build``, and ``Flash`` buttons at the top right to build and flash the partition table to the chip.

-   To read a partition from the connected device or flash a binary to one partition, use the :doc:`Device Partition Explorer <device-partition-explorer>`.
