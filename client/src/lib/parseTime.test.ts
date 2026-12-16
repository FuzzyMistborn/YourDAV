import { describe, expect, it } from 'vitest'
import { parseTime } from './parseTime.js'

const EN = ['AM', 'PM']
const h12 = (text: string, meridiems = EN) => parseTime(text, '12h', meridiems)
const h24 = (text: string) => parseTime(text, '24h', EN)

describe('parseTime', () => {
  it('reads the usual shorthands', () => {
    for (const text of ['2p', '2pm', '2 PM', '2 p.m.', '02pm']) expect(h12(text)).toEqual(['14:00'])
    for (const text of ['230pm', '2:30p', '2.30 p.m.', '2h30pm']) expect(h12(text)).toEqual(['14:30'])
    for (const text of ['9', '900', '9:00', '9h', '9h00']) expect(h24(text)).toEqual(['09:00'])
    expect(h24('1430')).toEqual(['14:30'])
  })

  it('keeps exact minutes', () => {
    expect(h24('9:07')).toEqual(['09:07'])
  })

  it('handles noon and midnight', () => {
    expect(h12('12a')).toEqual(['00:00'])
    expect(h12('12p')).toEqual(['12:00'])
    expect(h12('12')).toEqual(['12:00', '00:00'])
  })

  it('guesses a bare 12h hour and offers the other reading', () => {
    expect(h12('3')).toEqual(['15:00', '03:00'])
    expect(h12('6:30')).toEqual(['18:30', '06:30'])
    expect(h12('7')).toEqual(['07:00', '19:00'])
    expect(h12('1130')).toEqual(['11:30', '23:30'])
  })

  it('takes leading zeros, 13-23 and 24h mode literally', () => {
    expect(h12('03')).toEqual(['03:00'])
    expect(h12('0030')).toEqual(['00:30'])
    expect(h12('15')).toEqual(['15:00'])
    expect(h24('3')).toEqual(['03:00'])
  })

  it('accepts localized am/pm labels', () => {
    expect(h12('2:30 p. m.', ['a. m.', 'p. m.'])).toEqual(['14:30'])
    expect(h12('9 a. m.', ['a. m.', 'p. m.'])).toEqual(['09:00'])
    expect(h12('2 p. m.', EN)).toEqual(['14:00'])
  })

  it('rejects anything that is not a time', () => {
    for (const text of ['', '  ', 'noon', '24', '9:60', '13pm', '0am', '12345', '9:5']) expect(h12(text)).toEqual([])
  })
})
