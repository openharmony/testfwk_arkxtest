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

#include "gtest/gtest.h"
#include "ui_controller.h"
#include "ui_driver.h"
#include "ui_model.h"
#include "mock_element_node_iterator.h"
#include "mock_controller.h"

using namespace OHOS::uitest;
using namespace std;

TEST(UiLogicalActionTest, parseUiLogicalAction)
{
    UiLogicalAction action = UiLogicalAction::CLICK;
    ASSERT_TRUE(ParseUiLogicalAction("click", action));
    ASSERT_EQ(action, UiLogicalAction::CLICK);
    ASSERT_TRUE(ParseUiLogicalAction("longClick", action));
    ASSERT_EQ(action, UiLogicalAction::LONG_CLICK);
    ASSERT_TRUE(ParseUiLogicalAction("scrollForward", action));
    ASSERT_EQ(action, UiLogicalAction::SCROLL_FORWARD);
    ASSERT_TRUE(ParseUiLogicalAction("scrollBackward", action));
    ASSERT_EQ(action, UiLogicalAction::SCROLL_BACKWARD);
    ASSERT_FALSE(ParseUiLogicalAction("Click", action));
    ASSERT_FALSE(ParseUiLogicalAction("doubleClick", action));
    ASSERT_FALSE(ParseUiLogicalAction("drag", action));
    ASSERT_FALSE(ParseUiLogicalAction("help", action));
    ASSERT_FALSE(ParseUiLogicalAction("", action));
}

TEST(UiLogicalActionTest, describeUiLogicalAction)
{
    const std::vector<string> names = {"click", "longClick", "scrollForward", "scrollBackward"};
    for (const auto &name : names) {
        UiLogicalAction action = UiLogicalAction::CLICK;
        ASSERT_TRUE(ParseUiLogicalAction(name, action));
        ASSERT_EQ(DescribeUiLogicalAction(action), name);
    }
}

TEST(UiLogicalActionTest, executeAccessibilityActionViaMockController)
{
    MockController controller;
    UiController &controllerRef = controller;
    UiActionTarget target{25, 1234, -1};
    auto error = ApiCallErr(NO_ERROR);
    controllerRef.ExecuteAccessibilityAction(target, UiLogicalAction::CLICK, error);
    ASSERT_EQ(error.code_, NO_ERROR);
    ASSERT_EQ(controller.GetLastActionWindowId(), 25);
    ASSERT_EQ(controller.GetLastActionAccessibilityId(), 1234);
    ASSERT_EQ(controller.GetLastAction(), UiLogicalAction::CLICK);
    ASSERT_EQ(controller.GetActionCallCount(), 1);

    UiActionTarget target2{26, 5678, 1};
    controller.SetExecuteAccessibilityActionError(
        ApiCallErr(ERR_OPERATION_UNSUPPORTED, "Action is not supported by the target widget"));
    controllerRef.ExecuteAccessibilityAction(target2, UiLogicalAction::SCROLL_BACKWARD, error);
    ASSERT_EQ(error.code_, ERR_OPERATION_UNSUPPORTED);
    ASSERT_EQ(controller.GetLastActionWindowId(), 26);
    ASSERT_EQ(controller.GetLastActionAccessibilityId(), 5678);
    ASSERT_EQ(controller.GetLastAction(), UiLogicalAction::SCROLL_BACKWARD);
    ASSERT_EQ(controller.GetActionCallCount(), 2);
}

TEST(UiLogicalActionTest, executeAccessibilityActionViaDriver)
{
    auto mockController = make_unique<MockController>();
    auto *controller = mockController.get();
    UiDriver::RegisterController(move(mockController));
    auto driver = UiDriver();
    UiActionTarget target{11, 22, -1};
    auto error = ApiCallErr(NO_ERROR);
    driver.ExecuteAccessibilityAction(target, UiLogicalAction::SCROLL_FORWARD, error);
    ASSERT_EQ(error.code_, NO_ERROR);
    ASSERT_EQ(controller->GetLastActionWindowId(), 11);
    ASSERT_EQ(controller->GetLastActionAccessibilityId(), 22);
    ASSERT_EQ(controller->GetLastAction(), UiLogicalAction::SCROLL_FORWARD);

    UiActionTarget target2{33, 44, 0};
    controller->SetExecuteAccessibilityActionError(
        ApiCallErr(ERR_COMPONENT_LOST, "Find widget by accessibilityId failed"));
    driver.ExecuteAccessibilityAction(target2, UiLogicalAction::CLICK, error);
    ASSERT_EQ(error.code_, ERR_COMPONENT_LOST);
    ASSERT_EQ(controller->GetLastActionWindowId(), 33);
    ASSERT_EQ(controller->GetLastActionAccessibilityId(), 44);
    ASSERT_EQ(controller->GetLastAction(), UiLogicalAction::CLICK);
    // restore the process-global controller to a clean mock for other test cases
    UiDriver::RegisterController(make_unique<MockController>());
}
