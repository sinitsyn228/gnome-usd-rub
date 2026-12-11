# USD/RUB Widget

Виджет для рабочего стола GNOME Shell с курсом доллара к рублю по данным ЦБ РФ:
текущий курс, изменение за день (в рублях и процентах) и график за последние 30 торговых дней.

Виджет лежит на слое рабочего стола и не реагирует на клики. Если установлен
[USA Clock](https://github.com/sinitsyn228/gnome-usa-clock), встаёт прямо под него
по его левому краю и ширине. Без него садится в правую часть экрана.

Акцентный цвет (линия графика, заливка, плашка с изменением) берётся из акцента GNOME
и меняется сразу при смене в настройках.

![USD/RUB](screenshot.png)

## Установка

Нужен GNOME Shell 51.

```sh
git clone https://github.com/sinitsyn228/gnome-usd-rub \
  ~/.local/share/gnome-shell/extensions/usd-rub@local
```

Перелогинься (на Wayland это обязательно), затем:

```sh
gnome-extensions enable usd-rub@local
```

## Настройка

В начале `extension.js`: `DAYS` — глубина графика, `REFRESH_SEC` — период обновления,
`ACCENTS` — цвета под каждый акцент GNOME, `GAP` — отступ от USA Clock.
Шрифты и размеры меняются в `stylesheet.css`.

## Данные

Курс: `cbr-xml-daily.ru`, история: `cbr.ru` (XML_dynamic). Обновление раз в 30 минут.

## Лицензия

MIT
