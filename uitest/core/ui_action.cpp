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

#include <algorithm>
#include <cmath>
#include "ui_action.h"

namespace OHOS::uitest {
    using namespace std;
    using namespace nlohmann;

    static void DecomposeClick(PointerMatrix &recv, const Point &point, const UiOpArgs &options)
    {
        constexpr uint32_t fingers = 1;
        constexpr uint32_t steps = 2;
        PointerMatrix pointer(fingers, steps);
        pointer.PushAction(TouchEvent {ActionStage::DOWN, point, 0, options.clickHoldMs_});
        pointer.PushAction(TouchEvent {ActionStage::UP, point, options.clickHoldMs_, 0});
        recv = move(pointer);
    }

    static void DecomposeLongClick(PointerMatrix &recv, const Point &point, const UiOpArgs &options)
    {
        // should sleep after touch-down to make long-click duration
        constexpr uint32_t fingers = 1;
        constexpr uint32_t steps = 2;
        PointerMatrix pointer(fingers, steps);
        pointer.PushAction(TouchEvent {ActionStage::DOWN, point, 0, options.longClickHoldMs_});
        pointer.PushAction(TouchEvent {ActionStage::UP, point, options.longClickHoldMs_, 0});
        recv = move(pointer);
    }

    static void DecomposeDoubleClick(PointerMatrix &recv, const Point &point, const UiOpArgs &options)
    {
        const auto msInterval = options.doubleClickIntervalMs_;
        constexpr uint32_t fingers = 1;
        constexpr uint32_t steps = 4;
        PointerMatrix pointer(fingers, steps);
        pointer.PushAction(TouchEvent {ActionStage::DOWN, point, 0, options.clickHoldMs_});
        pointer.PushAction(TouchEvent {ActionStage::UP, point, options.clickHoldMs_, msInterval});

        pointer.PushAction(TouchEvent {ActionStage::DOWN, point, 0, options.clickHoldMs_});
        pointer.PushAction(TouchEvent {ActionStage::UP, point, options.clickHoldMs_, 0});
        recv = move(pointer);
    }

    // Push a stationary MOVE at the swipe endpoint to hold for tailHoldMs before UP, simulating
    // "drag to corner - pause - release" one-step gesture. tailHoldMs = 0 means no hold (UP right after arrival).
    static void PushTailHoldAndUp(PointerMatrix &pointer, const Point &to, uint32_t arriveMs,
                                  uint32_t tailHoldMs, uint32_t intervalMs)
    {
        uint32_t upTimeOffsetMs = arriveMs;
        if (tailHoldMs > 0) {
            pointer.PushAction(TouchEvent {ActionStage::MOVE, to, arriveMs, tailHoldMs});
            upTimeOffsetMs += tailHoldMs;
        }
        pointer.PushAction(TouchEvent {ActionStage::UP, to, upTimeOffsetMs, intervalMs});
    }

    static void DecomposeComputeSwipe(PointerMatrix &recv, const Point &from, const Point &to, TouchOp type,
                                      const UiOpArgs &options)
    {
        if (from.displayId_ != to.displayId_) {
            LOG_W("Cross-screen operation is not support.");
            return;
        }
        const int32_t distanceX = to.px_ - from.px_;
        const int32_t distanceY = to.py_ - from.py_;
        const uint32_t distance = sqrt(distanceX * distanceX + distanceY * distanceY);
        const uint32_t timeCostMs = (distance * 1000) / options.swipeVelocityPps_;
        if (distance < 1) {
            // do not need to execute swipe
            return;
        }
        uint32_t steps = options.swipeStepsCounts_;
        uint32_t intervalMs = timeCostMs / steps + 1;
        constexpr uint32_t fingers = 1;
        constexpr uint32_t intervalMsInSwipe = 5;
        if (type != TouchOp::FLING) {
            steps = std::max(timeCostMs / intervalMsInSwipe, static_cast<uint32_t>(TWO));
            intervalMs = intervalMsInSwipe;
        }
        const uint32_t tailHoldMs = options.swipeTailHoldMs_;
        const uint32_t capacity = steps + 1 + (tailHoldMs > 0 ? 1 : 0);
        PointerMatrix pointer(fingers, capacity);

        pointer.PushAction(TouchEvent {ActionStage::DOWN, from, 0, intervalMs});
        float stepLengthX = static_cast<double>(distanceX) / static_cast<double>(steps);
        float stepLengthY = static_cast<double>(distanceY) / static_cast<double>(steps);

        for (uint32_t step = 1; step < steps; step++) {
            const int32_t pointX = from.px_ + stepLengthX * step;
            const int32_t pointY = from.py_ + stepLengthY * step;
            const uint32_t timeOffsetMs = (timeCostMs * step) / steps;
            Point wayPoint(pointX, pointY, from.displayId_);
            pointer.PushAction(TouchEvent {ActionStage::MOVE, wayPoint, timeOffsetMs, intervalMs});
        }

        PushTailHoldAndUp(pointer, to, timeCostMs, tailHoldMs, intervalMs);
        if (type == TouchOp::DRAG) {
            // drag needs longPressDown firstly
            pointer.At(fingers - 1, 0).holdMs_ += options.longClickHoldMs_;
            for (uint32_t idx = 1; idx < pointer.GetSize(); idx++) {
                pointer.At(fingers - 1, idx).downTimeOffsetMs_ += options.longClickHoldMs_;
            }
        }
        recv = move(pointer);
    }

    void GenericClick::Decompose(PointerMatrix &recv, const UiOpArgs &options) const
    {
        DCHECK(type_ >= TouchOp::CLICK && type_ <= TouchOp::DOUBLE_CLICK_P);
        switch (type_) {
            case CLICK:
                DecomposeClick(recv, point_, options);
                break;
            case LONG_CLICK:
                DecomposeLongClick(recv, point_, options);
                break;
            case DOUBLE_CLICK_P:
                DecomposeDoubleClick(recv, point_, options);
                break;
            default:
                break;
        }
        for (uint32_t index = 0; index < recv.GetSize(); index++) {
            recv.At(recv.GetFingers() - 1, index).flags_ = type_;
        }
    }

    void GenericMultiClick::Decompose(PointerMatrix &recv, const UiOpArgs &options) const
    {
        auto fingers = points_.size();
        auto steps = times_ * TWO;
        const auto msInterval = options.doubleClickIntervalMs_;
        PointerMatrix pointer(fingers, steps);
        for (auto finger = 0; finger < fingers; finger++) {
            for (auto time = 0; time < times_; time++) {
                pointer.PushAction(TouchEvent {ActionStage::DOWN, points_[finger], 0, options.clickHoldMs_});
                pointer.PushAction(TouchEvent {ActionStage::UP, points_[finger], options.clickHoldMs_, msInterval});
            }
        }
        pointer.SetSyncInject();
        recv = move(pointer);
    }
    void GenericSwipe::Decompose(PointerMatrix &recv, const UiOpArgs &options) const
    {
        DCHECK(type_ >= TouchOp::SWIPE && type_ <= TouchOp::FLING);
        DecomposeComputeSwipe(recv, from_, to_, type_, options);
        for (uint32_t index = 0; index < recv.GetSize(); index++) {
            recv.At(recv.GetFingers() - 1, index).flags_ = type_;
        }
    }

    void GenericPinch::Decompose(PointerMatrix &recv, const UiOpArgs &options) const
    {
        const int32_t distanceX0 = abs(rect_.GetCenterX() - rect_.left_) * abs(scale_ - 1);
        PointerMatrix pointer1;
        PointerMatrix pointer2;
        if (scale_ > 1) {
            auto fromPoint0 = Point(rect_.GetCenterX() - options.pinchWidgetDeadZone_, rect_.GetCenterY(),
                rect_.displayId_);
            auto toPoint0 = Point((fromPoint0.px_ - distanceX0), rect_.GetCenterY(), rect_.displayId_);
            auto fromPoint1 = Point(rect_.GetCenterX() + options.pinchWidgetDeadZone_, rect_.GetCenterY(),
                rect_.displayId_);
            auto toPoint1 = Point((fromPoint1.px_ + distanceX0), rect_.GetCenterY(), rect_.displayId_);
            DecomposeComputeSwipe(pointer1, fromPoint0, toPoint0, TouchOp::SWIPE, options);
            DecomposeComputeSwipe(pointer2, fromPoint1, toPoint1, TouchOp::SWIPE, options);
        } else if (scale_ < 1) {
            auto fromPoint0 = Point(rect_.left_ + options.pinchWidgetDeadZone_, rect_.GetCenterY(), rect_.displayId_);
            auto toPoint0 = Point((fromPoint0.px_ + distanceX0), rect_.GetCenterY(), rect_.displayId_);
            auto fromPoint1 = Point(rect_.right_ - options.pinchWidgetDeadZone_, rect_.GetCenterY(), rect_.displayId_);
            auto toPoint1 = Point((fromPoint1.px_ - distanceX0), rect_.GetCenterY(), rect_.displayId_);
            DecomposeComputeSwipe(pointer1, fromPoint0, toPoint0, TouchOp::SWIPE, options);
            DecomposeComputeSwipe(pointer2, fromPoint1, toPoint1, TouchOp::SWIPE, options);
        }

        PointerMatrix pointer3(pointer1.GetFingers() + pointer2.GetFingers(), pointer1.GetSteps());
        for (uint32_t index = 0; index < pointer1.GetSize(); index++) {
            pointer3.PushAction(pointer1.At(0, index));
        }
        for (uint32_t index = 0; index < pointer2.GetSize(); index++) {
            pointer3.PushAction(pointer2.At(0, index));
        }
        recv = move(pointer3);
    }

    void MultiPointerAction::Decompose(PointerMatrix &recv, const UiOpArgs &options) const
    {
        PointerMatrix matrix(pointers_.GetFingers(), pointers_.GetSteps() + 1);
        constexpr int32_t flag = 0x10000; // set the low 16 bits of data as coordinates.
        for (uint32_t finger = 0; finger < pointers_.GetFingers(); finger++) {
            uint32_t timeOffsetMs = 0;
            uint32_t intervalMs = 0;
            constexpr uint32_t unitConversionConstant = 1000;
            for (uint32_t step = 0; step < pointers_.GetSteps() - 1; step++) {
                if (pointers_.At(finger, step + 1).point_.displayId_ != pointers_.At(finger, step).point_.displayId_) {
                    LOG_W("Cross-screen operation is not support.");
                    return;
                }
                auto displayId = pointers_.At(finger, step).point_.displayId_;
                const int32_t pxTo = (pointers_.At(finger, step + 1).point_.px_) % flag;
                const int32_t pxFrom = (pointers_.At(finger, step).point_.px_) % flag;
                const int32_t distanceX = pxTo - pxFrom;
                const int32_t pyTo = pointers_.At(finger, step + 1).point_.py_;
                const int32_t pyFrom = pointers_.At(finger, step).point_.py_;
                const int32_t distanceY = pyTo - pyFrom;
                auto stayMs = (pointers_.At(finger, step).point_.px_) / flag;
                const uint32_t distance = sqrt(distanceX * distanceX + distanceY * distanceY);
                intervalMs = (distance * unitConversionConstant) / options.swipeVelocityPps_;
                auto holdMs = (stayMs == 0) ? intervalMs : stayMs;
                if (step == 0) {
                    matrix.PushAction(TouchEvent {ActionStage::DOWN, {pxFrom, pyFrom, displayId}, 0, holdMs});
                } else {
                    timeOffsetMs += intervalMs;
                    matrix.PushAction(TouchEvent {ActionStage::MOVE, {pxFrom, pyFrom, displayId},
                        timeOffsetMs, holdMs});
                }
            }
            auto endPx = (pointers_.At(finger, pointers_.GetSteps() - 1).point_.px_) % flag;
            auto endPy = pointers_.At(finger, pointers_.GetSteps() - 1).point_.py_;
            auto displayId = pointers_.At(finger, pointers_.GetSteps() - 1).point_.displayId_;
            auto endTime = (pointers_.At(finger, pointers_.GetSteps() - 1).point_.px_) / flag;
            auto endStayTime = (endTime == 0) ? intervalMs : endTime;
            matrix.PushAction(TouchEvent {ActionStage::MOVE, {endPx, endPy, displayId}, timeOffsetMs, endStayTime});
            matrix.PushAction(TouchEvent {ActionStage::UP, {endPx, endPy, displayId}, timeOffsetMs, intervalMs});
        }
        recv = move(matrix);
    }

    void TouchPadAction::Decompose(vector<TouchPadEvent> &recv, const UiOpArgs &options,
                                   const Point displaySize) const
    {
        int32_t displayCenterX = displaySize.px_ / TWO;
        int32_t displayCenterY = displaySize.py_ / TWO;
        int32_t pxFrom = displayCenterX;
        int32_t pyFrom = displayCenterY;
        int32_t pxTo = displayCenterX;
        int32_t pyTo = displayCenterY;
        switch (direction_) {
            case TO_LEFT:
                pxFrom += displayCenterX / TWO;
                pxTo -= displayCenterX / TWO;
                break;
            case TO_RIGHT:
                pxFrom -= displayCenterX / TWO;
                pxTo += displayCenterX / TWO;
                break;
            case TO_UP:
                pyFrom += displayCenterY / TWO;
                pyTo -= displayCenterY / TWO;
                break;
            case TO_DOWN:
                pyFrom -= displayCenterY / TWO;
                pyTo += displayCenterY / TWO;
                break;
            default:
                break;
        }
        const int32_t distanceX = pxTo - pxFrom;
        const int32_t distanceY = pyTo - pyFrom;
        const uint32_t distance = sqrt(distanceX * distanceX + distanceY * distanceY);
        const uint32_t timeCostMs = (distance * 1000) / options.swipeVelocityPps_;
        constexpr uint32_t intervalMs = 5;
        uint32_t steps = std::max(timeCostMs / intervalMs, static_cast<uint32_t>(TWO));
        recv.push_back(TouchPadEvent {ActionStage::DOWN, {pxFrom, pyFrom}, fingers_, intervalMs});
        float stepLengthX = static_cast<double>(distanceX) / static_cast<double>(steps);
        float stepLengthY = static_cast<double>(distanceY) / static_cast<double>(steps);
        for (uint32_t step = 1; step < steps; step++) {
            const int32_t pointX = pxFrom + stepLengthX * step;
            const int32_t pointY = pyFrom + stepLengthY * step;
            recv.push_back(TouchPadEvent {ActionStage::MOVE, {pointX, pointY}, fingers_, intervalMs});
        }
        if (stay_) {
            uint32_t stayPointerTimes = 5;
            for (uint32_t stayPointerTime = 0; stayPointerTime < stayPointerTimes; stayPointerTime++) {
                recv.push_back(TouchPadEvent {ActionStage::MOVE, {pxTo, pyTo}, fingers_, 200});
            }
        }
        recv.push_back(TouchPadEvent {ActionStage::UP, {pxTo, pyTo}, fingers_, intervalMs});
    }

    PointerMatrix::PointerMatrix() {};

    PointerMatrix::PointerMatrix(uint32_t fingersNum, uint32_t stepsNum)
    {
        this->fingerNum_ = fingersNum;
        this->stepNum_ = stepsNum;
        this->capacity_ = this->fingerNum_ * this->stepNum_;
        this->size_ = 0;
        this->data_ = std::make_unique<TouchEvent[]>(this->capacity_);
    }

    PointerMatrix& PointerMatrix::operator=(PointerMatrix&& other)
    {
        this->data_ = move(other.data_);
        this->fingerNum_ = other.fingerNum_;
        this->stepNum_ = other.stepNum_;
        this->capacity_ = other.capacity_;
        this->size_ = other.size_;
        this->syncInject_ = other.syncInject_;
        other.fingerNum_ = 0;
        other.stepNum_ = 0;
        other.capacity_ = 0;
        other.size_ = 0;
        return *this;
    }

    PointerMatrix::~PointerMatrix() {}

    void PointerMatrix::PushAction(const TouchEvent& ptr)
    {
        if (this->capacity_ == this->size_) {
            return;
        }
        *(this->data_.get() + this->size_) = ptr;
        this->size_++;
    }

    bool PointerMatrix::Empty() const
    {
        if (this->size_ == 0) {
            return true;
        }
        return false;
    }

    TouchEvent& PointerMatrix::At(uint32_t fingerIndex, uint32_t stepIndex) const
    {
        return *(this->data_.get() + (fingerIndex * this->stepNum_ + stepIndex));
    }

    uint32_t PointerMatrix::GetCapacity() const
    {
        return this->capacity_;
    }

    uint32_t PointerMatrix::GetSize() const
    {
        return this->size_;
    }

    uint32_t PointerMatrix::GetSteps() const
    {
        return this->stepNum_;
    }

    uint32_t PointerMatrix::GetFingers() const
    {
        return this->fingerNum_;
    }

    void PointerMatrix::SetToolType(const TouchToolType type)
    {
        touchToolType_ = type;
    }

    TouchToolType PointerMatrix::GetToolType() const
    {
        return touchToolType_;
    }

    void PointerMatrix::SetTouchPressure(const float pressure)
    {
        touchPressure_ = pressure;
    }

    float PointerMatrix::GetTouchPressure() const
    {
        return touchPressure_;
    }

    bool PointerMatrix::IsSyncInject() const
    {
        return syncInject_;
    }

    void PointerMatrix::SetSyncInject()
    {
        syncInject_ = true;
    }

    void PointerMatrix::ConvertToPenEvents(PointerMatrix &recv) const
    {
        DCHECK(this->fingerNum_ == 1);
        recv.SetToolType(TouchToolType::PEN);
        constexpr uint32_t intervalMs = 5;
        recv.PushAction(TouchEvent { ActionStage::PROXIMITY_IN, this->At(0, 0).point_, 0, intervalMs });
        for (uint32_t step = 0; step < stepNum_; step++) {
            auto touchEvent = At(0, step);
            recv.PushAction(touchEvent);
        }
        recv.PushAction(TouchEvent { ActionStage::PROXIMITY_OUT, this->At(0, this->GetSteps() - 1).point_, 0,
            intervalMs });
    }

    void PointerMatrix::ConvertToMouseEvents(vector<MouseEvent> &recv) const
    {
        for (uint32_t finger = 0; finger < fingerNum_; finger++) {
            for (uint32_t step = 0; step < stepNum_; step++) {
                auto prevTouchEvent = At(finger, step);
                if (step > 0) {
                    prevTouchEvent = At(finger, step - 1);
                }
                auto touchEvent = At(finger, step);
                Point rawDelta(touchEvent.point_.px_ - prevTouchEvent.point_.px_,
                               touchEvent.point_.py_ - prevTouchEvent.point_.py_);
                recv.push_back(MouseEvent {touchEvent.stage_, touchEvent.point_, MouseButton::BUTTON_LEFT, {},
                                           touchEvent.holdMs_, TouchToolType::MOUSE, rawDelta});
            }
        }
    }

    void MouseMoveTo::Decompose(std::vector<MouseEvent> &recv, const UiOpArgs &opt) const
    {
        recv.push_back(MouseEvent {ActionStage::MOVE, point_, MouseButton::BUTTON_NONE, {}, 0});
    }

    void MouseSwipe::Decompose(std::vector<MouseEvent> &recv, const UiOpArgs &opt) const
    {
        DCHECK(type_ >= TouchOp::SWIPE && type_ <= TouchOp::DRAG);
        PointerMatrix touchEvents;
        DecomposeComputeSwipe(touchEvents, from_, to_, type_, opt);
        if (touchEvents.Empty()) {
            return;
        }
        touchEvents.ConvertToMouseEvents(recv);
        if (type_ == TouchOp::SWIPE) {
            recv.front().stage_ = ActionStage::MOVE;
            recv.back().stage_ = ActionStage::MOVE;
            for (size_t index = 0; index < recv.size(); index++) {
                recv[index].button_ = MouseButton::BUTTON_NONE;
            }
        }
        if (key1_ != UNASSIGNED || key2_ != UNASSIGNED) {
            vector<KeyEvent> keyAction1;
            if (key1_ != UNASSIGNED) {
                keyAction1.push_back(KeyEvent {ActionStage::DOWN, key1_, opt.keyHoldMs_});
            }
            if (key2_ != UNASSIGNED) {
                keyAction1.push_back(KeyEvent {ActionStage::DOWN, key2_, opt.keyHoldMs_});
            }
            auto keyDown = MouseEvent {ActionStage::MOVE, from_, MouseButton::BUTTON_NONE,
                keyAction1, opt.clickHoldMs_};
            recv.insert(recv.begin(), keyDown);
            vector<KeyEvent> keyAction2;
            if (key1_ != UNASSIGNED) {
                keyAction2.push_back(KeyEvent {ActionStage::UP, key1_, opt.keyHoldMs_});
            }
            if (key2_ != UNASSIGNED) {
                keyAction2.push_back(KeyEvent {ActionStage::UP, key2_, opt.keyHoldMs_});
            }
            auto keyUp = MouseEvent {ActionStage::NONE, to_, MouseButton::BUTTON_NONE,
                keyAction2, 0};
            recv.push_back(keyUp);
        }
    }

    void MouseSwipe::DecomposeCrossScreen(std::vector<MouseEvent> &recv, const UiOpArgs &opt,
                                          const Point &fromBoundary, const Point &toBoundary) const
    {
        DCHECK(type_ == TouchOp::DRAG);
        PointerMatrix touchEvents;
        DecomposeCrossScreenSwipeInternal(touchEvents, fromBoundary, toBoundary, opt);
        touchEvents.ConvertToMouseEvents(recv);
        if (recv.empty()) {
            return;
        }
        if (key1_ != UNASSIGNED || key2_ != UNASSIGNED) {
            vector<KeyEvent> keyAction1;
            if (key1_ != UNASSIGNED) {
                keyAction1.push_back(KeyEvent {ActionStage::DOWN, key1_, opt.keyHoldMs_});
            }
            if (key2_ != UNASSIGNED) {
                keyAction1.push_back(KeyEvent {ActionStage::DOWN, key2_, opt.keyHoldMs_});
            }
            auto keyDown = MouseEvent {ActionStage::MOVE, from_, MouseButton::BUTTON_NONE, keyAction1,
                                       opt.clickHoldMs_};
            recv.insert(recv.begin(), keyDown);
            vector<KeyEvent> keyAction2;
            if (key1_ != UNASSIGNED) {
                keyAction2.push_back(KeyEvent {ActionStage::UP, key1_, opt.keyHoldMs_});
            }
            if (key2_ != UNASSIGNED) {
                keyAction2.push_back(KeyEvent {ActionStage::UP, key2_, opt.keyHoldMs_});
            }
            auto keyUp = MouseEvent {ActionStage::NONE, to_, MouseButton::BUTTON_NONE, keyAction2, 0};
            recv.push_back(keyUp);
        }
    }

    void MouseSwipe::DecomposeCrossScreenSwipeInternal(PointerMatrix &recv, const Point &fromBoundary,
                                                       const Point &toBoundary, const UiOpArgs &options) const
    {
        PointerMatrix segment1;
        DecomposeComputeSwipe(segment1, from_, fromBoundary, type_, options);
        PointerMatrix segment2;
        DecomposeComputeSwipe(segment2, toBoundary, to_, type_, options);
        uint32_t steps1 = segment1.GetSteps();
        uint32_t steps2 = segment2.GetSteps();
        PointerMatrix result(ONE, steps1 + steps2 - ONE);
        for (uint32_t step = ZERO; step < steps1; step++) {
            result.At(ZERO, step) = segment1.At(ZERO, step);
        }
        result.At(ZERO, steps1 - ONE).stage_ = ActionStage::MOVE;
        for (uint32_t step = ONE; step < steps2; step++) {
            result.At(ZERO, steps1 + step - 1) = segment2.At(ZERO, step);
        }
        recv = move(result);
    }

    void MouseClick::Decompose(std::vector<MouseEvent> &recv, const UiOpArgs &opt) const
    {
        DCHECK(type_ >= TouchOp::CLICK && type_ <= TouchOp::DOUBLE_CLICK_P);
        PointerMatrix touchEvents;
        switch (type_) {
            case CLICK:
                DecomposeClick(touchEvents, point_, opt);
                break;
            case LONG_CLICK:
                DecomposeLongClick(touchEvents, point_, opt);
                break;
            case DOUBLE_CLICK_P:
                DecomposeDoubleClick(touchEvents, point_, opt);
                break;
            default:
                break;
        }
        touchEvents.ConvertToMouseEvents(recv);
        for (size_t index = 0; index < recv.size(); index++) {
            recv[index].button_ = button_;
        }
        vector<KeyEvent> keyAction1;
        keyAction1.push_back(KeyEvent {ActionStage::DOWN, key1_, opt.keyHoldMs_});
        keyAction1.push_back(KeyEvent {ActionStage::DOWN, key2_, opt.keyHoldMs_});
        auto keyDown = MouseEvent {ActionStage::MOVE, point_, MouseButton::BUTTON_NONE, keyAction1, opt.clickHoldMs_};
        recv.insert(recv.begin(), keyDown);

        vector<KeyEvent> keyAction2;
        keyAction2.push_back(KeyEvent {ActionStage::UP, key1_, opt.keyHoldMs_});
        keyAction2.push_back(KeyEvent {ActionStage::UP, key2_, opt.keyHoldMs_});
        auto keyUp = MouseEvent {ActionStage::NONE, point_, MouseButton::BUTTON_NONE, keyAction2, 0};
        recv.push_back(keyUp);
    }

    void MouseScroll::Decompose(std::vector<MouseEvent> &recv, const UiOpArgs &opt) const
    {
        recv.push_back(MouseEvent {ActionStage::MOVE, point_, MouseButton::BUTTON_NONE, {}, 0});
        constexpr int32_t thousandMilliseconds = 1000;
        auto focusTimeMs = thousandMilliseconds / speed_ / 2;
        ActionStage stage = (scrollValue_ > 0) ? AXIS_DOWN : AXIS_UP;
        vector<KeyEvent> keyAction1;
        keyAction1.push_back(KeyEvent {ActionStage::DOWN, key1_, opt.keyHoldMs_});
        keyAction1.push_back(KeyEvent {ActionStage::DOWN, key2_, opt.keyHoldMs_});
        recv.push_back(MouseEvent {ActionStage::AXIS_BEGIN, point_, MouseButton::BUTTON_NONE, keyAction1, focusTimeMs});
        recv.push_back(MouseEvent {stage, point_, MouseButton::BUTTON_NONE, {}, focusTimeMs});
        recv.push_back(MouseEvent {ActionStage::AXIS_STOP, point_, MouseButton::BUTTON_NONE, {}, focusTimeMs});

        auto steps = abs(scrollValue_);
        for (auto index = 1; index < steps - 1; index++) {
            recv.push_back(MouseEvent {ActionStage::AXIS_BEGIN, point_, MouseButton::BUTTON_NONE, {}, focusTimeMs});
            recv.push_back(MouseEvent {stage, point_, MouseButton::BUTTON_NONE, {}, focusTimeMs});
            recv.push_back(MouseEvent {ActionStage::AXIS_STOP, point_, MouseButton::BUTTON_NONE, {}, focusTimeMs});
        }

        vector<KeyEvent> keyAction2;
        keyAction2.push_back(KeyEvent {ActionStage::UP, key1_, opt.keyHoldMs_});
        keyAction2.push_back(KeyEvent {ActionStage::UP, key2_, opt.keyHoldMs_});
        if (steps > 1) {
            recv.push_back(MouseEvent {ActionStage::AXIS_BEGIN, point_, MouseButton::BUTTON_NONE, {}, focusTimeMs});
            recv.push_back(MouseEvent {stage, point_, MouseButton::BUTTON_NONE, {}, focusTimeMs});
            recv.push_back(MouseEvent {ActionStage::AXIS_STOP, point_, MouseButton::BUTTON_NONE, keyAction2,
                                       focusTimeMs});
        } else {
            recv.push_back(MouseEvent {ActionStage::NONE, point_, MouseButton::BUTTON_NONE, keyAction2, focusTimeMs});
        }
    }

    void TouchPadScroll::Decompose(std::vector<MouseEvent> &recv, const UiOpArgs &opt) const
    {
        recv.push_back(MouseEvent {ActionStage::MOVE, point_, MouseButton::BUTTON_NONE, {}, 0});
        constexpr int32_t thousandMilliseconds = 1000;
        auto focusTimeMs = thousandMilliseconds / speed_ / 2;
        ActionStage stage;
        if (isVertical_) {
            stage = (scrollValue_ > 0) ? AXIS_DOWN : AXIS_UP;
        } else {
            stage = (scrollValue_ > 0) ? AXIS_RIGHT : AXIS_LEFT;
        }
        recv.push_back(MouseEvent {ActionStage::AXIS_BEGIN, point_, MouseButton::BUTTON_NONE, {}, focusTimeMs,
                                   TouchToolType::TOUCHPAD});
        auto steps = abs(scrollValue_);
        for (auto index = 0; index < steps; index++) {
            recv.push_back(MouseEvent {stage, point_, MouseButton::BUTTON_NONE, {}, focusTimeMs,
                                       TouchToolType::TOUCHPAD});
        }
        recv.push_back(MouseEvent {ActionStage::AXIS_STOP, point_, MouseButton::BUTTON_NONE, {}, focusTimeMs,
                                   TouchToolType::TOUCHPAD});
    }

    void GenericAtomicAction::Decompose(PointerMatrix &recv, const UiOpArgs &options) const
    {
        DCHECK(stage_ >= ActionStage::DOWN && stage_ <= ActionStage::UP);
        constexpr uint32_t fingers = 1;
        constexpr uint32_t steps = 1;
        PointerMatrix pointer(fingers, steps);
        pointer.PushAction(TouchEvent {stage_, point_, 0, 0, 0});
        recv = move(pointer);
    }

    void GenericAtomicMouseAction::Decompose(std::vector<MouseEvent> &recv, const UiOpArgs &options) const
    {
        DCHECK(stage_ >= ActionStage::DOWN && stage_ <= ActionStage::AXIS_STOP);
        recv.push_back(MouseEvent {stage_, point_, btn_, {}, 0});
    }

    void PenKeyAction::ComputeEvents(std::vector<KeyEvent> &recv, const UiOpArgs &opt) const
    {
        constexpr int32_t keyCodePenLightPinch = 3215;
        constexpr int32_t keyCodeF20 = 2823;
        constexpr int32_t keyCodeDpadUp = 2012;
        constexpr int32_t keyCodeDpadDown = 2013;
        constexpr int32_t keyCodeNumPad2 = 2;

        struct PenKeyMapping {
            PenKey key;
            PenMode mode;
            PenKeyOp operation;
            int32_t keyCode;
            int32_t clickCount;
        };
        const PenKeyMapping mappings[] = {
            {PenKey::HANDWRITING_KEY, PenMode::HANDWRITING_MODE, PenKeyOp::SINGLE_CLICK, keyCodePenLightPinch, ONE},
            {PenKey::HANDWRITING_KEY, PenMode::HANDWRITING_MODE, PenKeyOp::DOUBLE_CLICK, keyCodeF20, TWO},
            {PenKey::HANDWRITING_KEY, PenMode::AIR_MOUSE_MODE, PenKeyOp::SINGLE_CLICK, keyCodeDpadUp, ONE},
            {PenKey::HANDWRITING_KEY, PenMode::AIR_MOUSE_MODE, PenKeyOp::DOUBLE_CLICK, keyCodeNumPad2, ONE},
            {PenKey::SMART_KEY, PenMode::AIR_MOUSE_MODE, PenKeyOp::SINGLE_CLICK, keyCodeDpadDown, ONE}
        };
        for (const auto& mapping : mappings) {
            if (mapping.key != key_ || mapping.mode != mode_ || mapping.operation != operation_) {
                continue;
            }
            int32_t keyCode = mapping.keyCode;
            int32_t clickCount = mapping.clickCount;

            for (int32_t i = 0; i < clickCount; i++) {
                recv.push_back(KeyEvent {ActionStage::DOWN, keyCode, opt.keyHoldMs_});
                recv.push_back(KeyEvent {ActionStage::UP, keyCode, opt.keyHoldMs_});
            }
            return;
        }
    }

    void PenKeyAction::ComputeMouseEvents(std::vector<MouseEvent> &recv, const UiOpArgs &opt) const
    {
        if (!IsMouseKeyCombo()) {
            return;
        }
        constexpr int32_t keyCodePenAirMouse = 3214;
        int32_t clickCount = (operation_ == PenKeyOp::DOUBLE_CLICK) ? TWO : ONE;
        vector<KeyEvent> keyDownEvents;
        keyDownEvents.push_back(KeyEvent {ActionStage::DOWN, keyCodePenAirMouse, opt.keyHoldMs_});
        MouseEvent keyDown {ActionStage::MOVE, point_, MouseButton::BUTTON_NONE, keyDownEvents, opt.clickHoldMs_};
        recv.push_back(keyDown);
        for (int i = 0; i < clickCount; i++) {
            MouseEvent mouseDown {ActionStage::DOWN, point_, MouseButton::BUTTON_LEFT, {}, opt.clickHoldMs_};
            recv.push_back(mouseDown);
            MouseEvent mouseUp {ActionStage::UP, point_, MouseButton::BUTTON_LEFT, {}, 0};
            recv.push_back(mouseUp);
        }
        vector<KeyEvent> keyUpEvents;
        keyUpEvents.push_back(KeyEvent {ActionStage::UP, keyCodePenAirMouse, opt.keyHoldMs_});
        MouseEvent keyUp {ActionStage::NONE, point_, MouseButton::BUTTON_NONE, keyUpEvents, 0};
        recv.push_back(keyUp);
    }
}
