/*
 * Copyright (c) 2026 Huawei Device Co., Ltd.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

#include <iostream>
#include <string>
#include <map>
#include <tuple>
#include <functional>
#include "common_utils.h"
#include "testhelper_core.h"

namespace OHOS::testhelper {
    // Constants
    constexpr const char* VERSION = "1.1.1";
    constexpr const char* HELP_MSG = R"(
Usage:
  testhelper <command> [options]

Commands:
  get-time           Get current system time
  set-time <time>    Set system time (format: YYYY-MM-DD HH:MM:SS)
  get-timezone       Get current system timezone
  set-timezone <timezone>  Set system timezone (e.g., Asia/Shanghai)
  get-pastedata      Get pasteboard text content
  set-pastedata <text>     Set pasteboard text content
  clear-pastedata    Clear pasteboard content
  hide-keyboard      Hide input method keyboard
  get-fontname <font-path> Get font name from font file (/data/local/tmp/ files only)
  install-font <font-path>  Install font from font file (/data/local/tmp/ files only)
  uninstall-font <font-name>  Uninstall font by font name
  set-viewmode <dark|light>  Set view mode (dark or light)
  enable-location-mock     Enable location mock functionality
  disable-location-mock    Disable location mock and restore real location
  set-mocked-locations <path> [interval] Set mocked locations from GPX file
  enable-wifi               Enable WiFi
  disable-wifi              Disable WiFi
  enable-cellular-data      Enable cellular data
  disable-cellular-data     Disable cellular data
  enable-airplane-mode       Enable airplane mode
  disable-airplane-mode      Disable airplane mode
  help               Show this help message
  --version          Show version information
)";

    // Argument count validation map: command -> (min args, max args, usage)
    const std::map<std::string, std::tuple<int32_t, int32_t, std::string>> g_argCountMap = {
        {"get-time", std::make_tuple(2, 2, "testhelper get-time")},
        {"set-time", std::make_tuple(3, 4, "testhelper set-time <YYYY-MM-DD HH:MM:SS>")},
        {"get-timezone", std::make_tuple(2, 2, "testhelper get-timezone")},
        {"set-timezone", std::make_tuple(3, 3, "testhelper set-timezone <timezone>")},
        {"get-pastedata", std::make_tuple(2, 2, "testhelper get-pastedata")},
        {"set-pastedata", std::make_tuple(3, 3, "testhelper set-pastedata <text>")},
        {"clear-pastedata", std::make_tuple(2, 2, "testhelper clear-pastedata")},
        {"hide-keyboard", std::make_tuple(2, 2, "testhelper hide-keyboard")},
        {"get-fontname", std::make_tuple(3, 3, "testhelper get-fontname <font-path> (/data/local/tmp/ files only)")},
        {"install-font", std::make_tuple(3, 3, "testhelper install-font <font-path> (/data/local/tmp/ files only)")},
        {"uninstall-font", std::make_tuple(3, 3, "testhelper uninstall-font <font-name>")},
        {"set-viewmode", std::make_tuple(3, 3, "testhelper set-viewmode <dark|light>")},
        {"enable-location-mock", std::make_tuple(2, 2, "testhelper enable-location-mock")},
        {"disable-location-mock", std::make_tuple(2, 2, "testhelper disable-location-mock")},
        {"set-mocked-locations", std::make_tuple(3, 4, "testhelper set-mocked-locations <path>")},
        {"enable-wifi", std::make_tuple(2, 2, "testhelper enable-wifi")},
        {"disable-wifi", std::make_tuple(2, 2, "testhelper disable-wifi")},
        {"enable-cellular-data", std::make_tuple(2, 2, "testhelper enable-cellular-data")},
        {"disable-cellular-data", std::make_tuple(2, 2, "testhelper disable-cellular-data")},
        {"enable-airplane-mode", std::make_tuple(2, 2, "testhelper enable-airplane-mode")},
        {"disable-airplane-mode", std::make_tuple(2, 2, "testhelper disable-airplane-mode")},
        {"--version", std::make_tuple(2, 2, "testhelper --version")},
        {"help", std::make_tuple(2, 2, "testhelper help")},
    };

    // Validate argument count
    void ValidateArgCount(const std::string& command, int32_t argc)
    {
        auto it = g_argCountMap.find(command);
        if (it == g_argCountMap.end()) {
            PrintToConsole("Error: Invalid arguments.");
            _Exit(EXIT_FAILURE);
        }
        auto [minArgs, maxArgs, usage] = it->second;
        if (argc < minArgs || argc > maxArgs) {
            PrintToConsole("Error: Invalid arguments. Usage: " + usage);
            _Exit(EXIT_FAILURE);
        }
    }

    // Command handler type
    using CommandHandler = std::function<int32_t(TestHelperCore&, int32_t, char**)>;

    // Command handler registry
    const std::map<std::string, CommandHandler> g_commandHandlers = {
        {"get-time", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("get-time", argc);
            return core.HandleGetTime();
        }},
        {"set-time", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("set-time", argc);
            std::string timeStr;
            for (int i = TWO; i < argc; i++) {
                if (i > TWO) {
                    timeStr += " ";
                }
                timeStr += argv[i];
            }
            return core.HandleSetTime(timeStr);
        }},
        {"get-timezone", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("get-timezone", argc);
            return core.HandleGetTimezone();
        }},
        {"set-timezone", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("set-timezone", argc);
            std::string timezone(argv[TWO]);
            return core.HandleSetTimezone(timezone);
        }},
        {"get-pastedata", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("get-pastedata", argc);
            return core.HandleGetPasteData();
        }},
        {"set-pastedata", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("set-pastedata", argc);
            std::string text(argv[TWO]);
            return core.HandleSetPasteData(text);
        }},
        {"clear-pastedata", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("clear-pastedata", argc);
            return core.HandleClearPasteData();
        }},
        {"hide-keyboard", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("hide-keyboard", argc);
            return core.HandleHideKeyboard();
        }},
        {"get-fontname", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("get-fontname", argc);
            std::string fontPath(argv[TWO]);
            return core.HandleGetFontname(fontPath);
        }},
        {"install-font", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("install-font", argc);
            std::string fontPath(argv[TWO]);
            return core.HandleInstallFont(fontPath);
        }},
        {"uninstall-font", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("uninstall-font", argc);
            std::string fontName(argv[TWO]);
            return core.HandleUninstallFont(fontName);
        }},
        {"set-viewmode", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("set-viewmode", argc);
            std::string mode(argv[TWO]);
            return core.HandleSetViewMode(mode);
        }},
        {"enable-location-mock", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("enable-location-mock", argc);
            return core.HandleEnableLocationMock();
        }},
        {"disable-location-mock", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("disable-location-mock", argc);
            return core.HandleDisableLocationMock();
        }},
        {"set-mocked-locations", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("set-mocked-locations", argc);
            std::string gpxFile(argv[TWO]);
            int32_t timeInterval = 1;
            if (argc == FOUR) {
                std::string intervalStr(argv[THREE]);
                if (!SafeStoi(intervalStr, timeInterval)) {
                    PrintToConsole(
                        "Error: The parameter validation in timeInterval has failed. Integer value is required.");
                    return EXIT_FAILURE;
                }
            }
            return core.HandleSetMockedLocations(gpxFile, timeInterval);
        }},
        {"enable-wifi", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("enable-wifi", argc);
            return core.HandleSetWifiState(true);
        }},
        {"disable-wifi", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("disable-wifi", argc);
            return core.HandleSetWifiState(false);
        }},
        {"enable-cellular-data", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("enable-cellular-data", argc);
            return core.HandleSetCellularState(true);
        }},
        {"disable-cellular-data", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("disable-cellular-data", argc);
            return core.HandleSetCellularState(false);
        }},
        {"enable-airplane-mode", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("enable-airplane-mode", argc);
            return core.HandleSetAirplaneMode(true);
        }},
        {"disable-airplane-mode", [](TestHelperCore& core, int32_t argc, char** argv) -> int32_t {
            ValidateArgCount("disable-airplane-mode", argc);
            return core.HandleSetAirplaneMode(false);
        }},
    };

    // Main entry point
    extern "C" int main(int32_t argc, char *argv[])
    {
        if (argc < TWO) {
            PrintToConsole("Missing argument");
            PrintToConsole(HELP_MSG);
            return EXIT_FAILURE;
        }
        std::string command(argv[1]);
        if (command == "--version") {
            ValidateArgCount("--version", argc);
            PrintToConsole(VERSION);
            return EXIT_SUCCESS;
        } else if (command == "help") {
            ValidateArgCount("help", argc);
            PrintToConsole(HELP_MSG);
            return EXIT_SUCCESS;
        }
        auto it = g_commandHandlers.find(command);
        if (it != g_commandHandlers.end()) {
            TestHelperCore core;
            return it->second(core, argc, argv);
        } else {
            PrintToConsole("Illegal argument: " + command);
            PrintToConsole(HELP_MSG);
            return EXIT_FAILURE;
        }
    }
}
