---
name: TabletControl
description: 태블릿 펜으로 원본 화면 위에 수정안을 그리는 편집기
colors:
  violet: "#7657ec"
  lavender: "#b6a1ff"
  ink: "#ff535e"
  bg: "#191a1e"
  panel: "#24252b"
  rule: "#383940"
  muted: "#b4b4c0"
  light: "#f5f5fa"
  white: "#ffffff"
  button: "#d4d4df"
  field: "#191a20"
  group: "#292a31"
  preview: "#191a1f"
  frame: "#0f1013"
  selected-layer: "#413958"
typography:
  headline:
    fontFamily: '"Manrope Variable", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif'
    fontSize: "19px"
    fontWeight: 700
    lineHeight: 1.5
  title:
    fontFamily: '"Manrope Variable", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif'
    fontSize: "15px"
    fontWeight: 700
    lineHeight: 1.5
  body:
    fontFamily: '"Manrope Variable", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif'
    fontSize: "14px"
    fontWeight: 500
    letterSpacing: "-0.015em"
  label:
    fontFamily: '"Manrope Variable", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif'
    fontSize: "13px"
    fontWeight: 600
  value:
    fontFamily: '"Manrope Variable", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif'
    fontSize: "12px"
    fontWeight: 600
rounded:
  field: "8px"
  button: "9px"
  preview: "10px"
  window: "11px"
  group: "12px"
  tablet: "17px"
  phone: "27px"
spacing:
  compact: "2px"
  icon-gap: "8px"
  action: "12px"
  toolbar: "16px"
  properties: "18px"
  inset: "20px"
components:
  button-attach:
    backgroundColor: "{colors.violet}"
    textColor: "{colors.white}"
    rounded: "{rounded.button}"
    height: "40px"
    padding: "0 17px"
  button-action:
    textColor: "{colors.button}"
    rounded: "{rounded.button}"
    height: "40px"
    padding: "0 12px"
    typography: "{typography.label}"
  tool-selected:
    backgroundColor: "{colors.violet}"
    textColor: "{colors.white}"
    rounded: "{rounded.button}"
    width: "44px"
  input-text:
    backgroundColor: "{colors.field}"
    textColor: "{colors.light}"
    rounded: "{rounded.field}"
    typography: "{typography.body}"
    padding: "11px 12px"
  device-selector:
    backgroundColor: "{colors.group}"
    rounded: "{rounded.group}"
    padding: "3px"
  frame-tablet:
    backgroundColor: "{colors.frame}"
    rounded: "{rounded.tablet}"
  brush-preview:
    backgroundColor: "{colors.preview}"
    rounded: "{rounded.preview}"
    height: "60px"
    width: "100%"
  layer-selected:
    backgroundColor: "{colors.selected-layer}"
    rounded: "{rounded.button}"
    height: "50px"
    padding: "0 4px 0 9px"
    typography: "{typography.label}"
---

# Design System: TabletControl

## Overview

**Creative North Star: "인화지 검수대"**

어두운 남색 작업대에 화면 한 장을 올려놓는다. 옅은 점 격자는 작업 영역의 경계를 드러내고, 양쪽 도구와 속성은 같은 회색 패널에 놓인다.

왼쪽에서 펜을 고르면 오른쪽에 그 펜으로 그릴 획이 보인다. 사용자는 획의 색과 굵기를 확인한 뒤 화면에 표시하고, 잠긴 원본과 수정안을 같은 자리에서 번갈아 본다.

**Key Characteristics:**

- 기기 프레임 중앙에서 원본 비율을 유지하는 이미지
- 선택한 도구를 알리는 보라색과 펜 색을 보여 주는 미리보기
- 수정한 부분마다 독립된 레이어와 잠긴 원본

## Colors

### Primary

진보라(`violet`)는 선택한 도구, 켜진 스위치와 첨부 버튼에 쓴다. 연보라(`lavender`)는 키보드 초점과 슬라이더의 채운 구간에 쓴다.

### Secondary

산호색(`ink`)은 기본 펜 색이다. 색상 견본을 바꾸면 획 미리보기와 새로 그리는 선에 같은 색이 적용된다.

### Neutral

작업면(`bg`)보다 한 단계 밝은 패널(`panel`)을 가는 선(`rule`)으로 나눈다. 제목은 밝은 회색(`light`), 도움말과 레이어 수는 회보라(`muted`)로 표시한다.

**The Ink Rule.** 도구 선택은 보라색으로 표시하고, 획과 레이어 썸네일에는 사용자가 고른 잉크색을 쓴다.

## Typography

영문과 숫자는 Manrope Variable로 표시한다. 한글은 시스템 글꼴, Apple SD Gothic Neo, Noto Sans KR 순으로 적용한다. 대화상자 제목과 패널 제목은 굵기를 맞추고 크기로 구분한다. 슬라이더 값과 확대율에는 폭이 일정한 숫자를 쓴다.

## Layout

상단에는 파일과 연결, 실행 취소와 첨부를 둔다. 중앙의 기기 선택기는 화면 위에, 원본 비교와 확대, 패널 접기·펼치기 버튼은 화면 아래에 둔다. 작업면의 점 간격은 20px이다.

| 화면 너비 | 왼쪽 도구 | 오른쪽 속성·레이어 |
| --- | ---: | --- |
| 1150px 초과 | 72px | 278px |
| 931–1150px | 62px | 250px |
| 760–930px | 56px | 235px |
| 581–759px | 56px | 기본으로 접고 열면 256px 너비로 겹쳐 표시 |
| 580px 이하 | 48px | 기본으로 접고 열면 256px 너비로 겹쳐 표시 |

높이가 800px 이하면 획 미리보기와 레이어 행 높이를 각각 44px로 줄인다. 도구 열과 속성 패널은 각각 세로로 스크롤한다.

## Elevation & Depth

고정 패널은 배경색과 1px 구분선으로 나눈다. 기기 아래에는 부드러운 그림자를 두고 휴대폰과 태블릿은 검은 베젤과 회색 바깥선을 더한다. 대화상자를 열면 뒤쪽 작업면을 어둡게 덮는다.

## Shapes

버튼과 레이어 행은 같은 모서리 반경을 쓴다. 둥근 색상 견본은 선택 시 흰 테두리와 체크로 구분한다. 영역을 지정할 때는 점선, 개체를 옮길 때는 실선과 회전·크기 조절 손잡이를 표시한다.

## Components

- **도구와 버튼** — 선택된 도구는 보라색 바탕에 흰 아이콘을 쓴다. 키보드 초점은 2px 간격의 2px 외곽선으로 표시한다. 원본 비교 중에는 PNG 저장과 첨부가 비활성화된다.
- **입력란** — 어두운 바탕과 1px 테두리를 쓰고 초점은 버튼과 같은 방식으로 표시한다.
- **펜 속성** — 색상, 굵기, 불투명도와 필압을 획에 반영한다. 어두운 잉크를 고르면 미리보기 바탕이 밝아진다.
- **레이어** — 위에 그린 항목부터 썸네일, 이름, 잠금, 표시 여부를 한 행에 놓는다. 선택한 행은 어두운 보라색으로 채운다.
- **기기 프레임** — 웹과 데스크톱(1440 × 900)은 높이 32px의 창 표시줄을 공유한다. 웹은 주소 영역을 추가한다. 휴대폰(390 × 844)과 태블릿(1024 × 1366)은 기기 비율에 맞춰 틀을 그리고 원본 크기 모드는 이미지 비율을 따른다.

## Do's and Don'ts

### Do:

- **Do** 가져온 화면은 가로세로 비율을 유지해 프레임 중앙에 맞춘다.
- **Do** 원본을 레이어 목록 맨 아래에 잠금 아이콘과 함께 둔다.

### Don't:

- **Don't** 기기를 바꿀 때 가져온 화면의 색을 보정하지 않는다.
- **Don't** 수정안 PNG에 기기 프레임이나 선택 손잡이를 담지 않는다.
