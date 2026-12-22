/*
 * Copyright (c) 2021-2022 Huawei Device Co., Ltd.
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

#ifndef UI_CONTROLLER_H
#define UI_CONTROLLER_H

#include <list>
#include <string>
#include <sstream>
#include <memory>
#include <mutex>
#include <functional>
#include "nlohmann/json.hpp"
#include "ui_action.h"
#include "select_strategy.h"

namespace OHOS::uitest {

    // Forward declaration
    class Widget;

    enum WindowChangeType {
        WINDOW_UNDEFINED = 0,
        WINDOW_ADDED,
        WINDOW_REMOVED,
        WINDOW_BOUNDS_CHANGED,
    };

    enum ComponentEventType {
        COMPONENT_UNDEFINED = 0,
        COMPONENT_CLICKED,
        COMPONENT_LONG_CLICKED,
        COMPONENT_SCROLL_START,
        COMPONENT_SCROLL_END,
        COMPONENT_TEXT_CHANGED,
    };

    /**Logical actions dispatched to widgets via AAMS, window-visibility independent.*/
    enum class UiLogicalAction : uint8_t {
        CLICK,
        LONG_CLICK,
        SCROLL_FORWARD,
        SCROLL_BACKWARD,
    };

    /**Address of the widget that a logical action targets. displayId -1 means the default display.*/
    struct UiActionTarget {
        int32_t windowId = -1;
        int64_t accessibilityId = -1;
        int32_t displayId = -1;
    };

    bool ParseUiLogicalAction(string_view name, UiLogicalAction &action);
    string_view DescribeUiLogicalAction(UiLogicalAction action);
  
    struct UiEventSourceInfo {
        std::string bundleName;
        std::string text;
        std::string type;
        int32_t windowChangeType = 0;
        int32_t componentEventType = 0; // EventType
        int32_t windowId = 0;
        std::string componentId = "";
        Rect componentRect;
    };
    struct EventOptionsInfo {
        int32_t windowType = 0;
        std::string bundleName;
        bool isExistbundleName = false;
        uint64_t registerTime = 0;
        uint64_t timeOut = 0;
        int32_t componentType = 0;
        bool isExistOn = false;
        std::vector<WidgetMatchModel> selfMatchers = {};
        EventOptionsInfo() = default;
        string appLocator_ = "";
        int32_t displayLocator_ = -1;
    };

    class UiEventListener {
    public:
        UiEventListener() = default;
        virtual ~UiEventListener() = default;
        virtual void OnEvent(const std::string &event, const UiEventSourceInfo &source,
            Widget* widget = nullptr) {};
    };

    /**Query options for collecting UI windows from the system.*/
    struct WindowQueryOption {
        int32_t targetDisplay = -1;
        bool skipWaitForUiSteady = false;
        bool needAbilityInfo = false;
        bool includeCovered = false;
        // When false, callers guarantee they do not read Window::bundleName_ from this query result.
        bool needWindowBundleName = true;
    };

    class UiController {
    public:
        UiController() {};

        virtual ~UiController() = default;

        virtual bool Initialize(ApiCallErr &error)
        {
            return true;
        };

        virtual void GetUiWindows(std::map<int32_t, vector<Window>> &out, const WindowQueryOption &option) {};

        virtual bool GetWidgetsInWindow(const Window &winInfo, unique_ptr<ElementNodeIterator> &elementIterator,
            AamsWorkMode mode)
        {
            return false;
        };

        virtual void ExecuteAccessibilityAction(const UiActionTarget &target, UiLogicalAction action,
            ApiCallErr &error) {
            error = ApiCallErr(ERR_OPERATION_UNSUPPORTED, "Not implemented");
        };

        virtual bool WaitForUiSteady(uint32_t idleThresholdMs, uint32_t timeoutSec) const
        {
            return false;
        };

        virtual void InjectTouchEventSequence(const PointerMatrix& events) const {};

        virtual void InjectKeyEventSequence(const std::vector<KeyEvent>& events, int32_t displayId) const {};

        virtual void InjectMouseEventSequence(const vector<MouseEvent>& events) const {};

        virtual bool IsTouchPadExist() const
        {
            return false;
        };

        virtual void InjectTouchPadEventSequence(const vector<TouchPadEvent>& events) const {};

        virtual void PutTextToClipboard(std::string_view text, ApiCallErr &error, int32_t displayId) const {};

        virtual bool TakeScreenCap(int32_t fd, std::stringstream &errReceiver, int32_t displayId, Rect rect) const
        {
            return false;
        };

        virtual bool GetCharKeyCode(char ch, int32_t& code, int32_t& ctrlCode) const
        {
            return false;
        };

        virtual void SetDisplayRotation(DisplayRotation rotation) const {};

        virtual DisplayRotation GetDisplayRotation(int32_t displayId) const
        {
            return ROTATION_0;
        };

        virtual int32_t GetScreenOrientation(int32_t displayId) const
        {
            return 0;
        };

        virtual void SetDisplayRotationEnabled(bool enabled) const {};

        virtual Point GetDisplaySize(int32_t displayId) const
        {
            return Point(0, 0);
        };

        virtual Point GetDisplayDensity(int32_t displayId) const
        {
            return Point(0, 0);
        };

        virtual bool IsScreenOn() const
        {
            return true;
        };

        /**
         * Tells if this controller is effective for current UI.
         * */
        virtual bool IsWorkable() const = 0;

        virtual bool IsWearable() const = 0;

        virtual bool IsPenKeySupported(bool shouldConnectPen) const = 0;

        virtual bool IsAdjustWindowModeEnable() const = 0;

        virtual bool IsKnuckleSnapshotEnable() const = 0;

        virtual bool IsKnuckleRecordEnable() const = 0;

        virtual void RegisterUiEventListener(std::shared_ptr<UiEventListener> listener) const {};

        virtual void GetHidumperInfo(std::string windowId, char **buf, size_t &len) {};

        virtual bool CheckDisplayExist(int32_t displayId) const
        {
            return true;
        };

        struct DisplayOffset {
            int32_t displayId;
            int32_t offsetX;
            int32_t offsetY;
        };

        virtual Point ConvertRelativeToGlobal(const Point &point, ApiCallErr &error) const
        {
            error = ApiCallErr(ERR_OPERATION_UNSUPPORTED, "Not implemented");
            return Point();
        }

        virtual void CloseAamsEvent() const {};
        virtual void OpenAamsEvent() const {};
        virtual void ChangeWindowMode(int32_t windowId, WindowMode mode) const {};
        virtual bool IsPcWindowMode() const
        {
            return false;
        }
        virtual int32_t GetValidDisplayId(int32_t id) const
        {
            return 0;
        };
    };
}

#endif
