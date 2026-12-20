import { useCallback, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { ErrorNotice, LoadingCards } from '@/components/page-feedback'
import { useRemote } from '@/hooks/use-remote'
import { formatDate } from '@/lib/format'
import { type Api, type ShowFilters } from '@/lib/api'

const emptyFilters: ShowFilters = { search: '', type: '', city: '', dateFrom: '', dateTo: '' }
const cities = ['Warsaw', 'Krakow', 'Gdansk', 'Wroclaw', 'Poznan']

export function Shows({ api }: { api: Api }) {
  const [draft, setDraft] = useState(emptyFilters)
  const [filters, setFilters] = useState(emptyFilters)
  const [validation, setValidation] = useState('')
  const load = useCallback((signal: AbortSignal) => api.shows(filters, signal), [api, filters])
  const { data, loading, error, reload } = useRemote(load)

  function update<K extends keyof ShowFilters>(key: K, value: ShowFilters[K]) {
    setDraft(current => ({ ...current, [key]: value }))
    setValidation('')
  }

  function apply(event: FormEvent) {
    event.preventDefault()
    if (draft.dateFrom && draft.dateTo && draft.dateFrom > draft.dateTo) {
      setValidation('The end date must be on or after the start date.')
      return
    }
    setFilters({ ...draft })
  }

  function reset() {
    setDraft(emptyFilters)
    setFilters({ ...emptyFilters })
    setValidation('')
  }

  return <section className="grid gap-6">
    <div><h1 className="text-3xl font-semibold tracking-tight">Discover shows</h1>
      <p className="mt-1 text-muted-foreground">Find your next concert, theatre show, sporting event or stand-up performance.</p></div>
    <Card>
      <CardContent>
        <form onSubmit={apply} className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <div className="grid gap-2"><Label htmlFor="search">Show name</Label>
              <Input id="search" placeholder="Search shows" maxLength={200} value={draft.search} onChange={e => update('search', e.target.value)} /></div>
            <div className="grid gap-2"><Label htmlFor="type">Type</Label>
              <NativeSelect id="type" className="w-full" value={draft.type} onChange={e => update('type', e.target.value as ShowFilters['type'])}>
                <NativeSelectOption value="">All types</NativeSelectOption><NativeSelectOption value="concert">Concert</NativeSelectOption><NativeSelectOption value="theatre">Theatre</NativeSelectOption><NativeSelectOption value="sport">Sport</NativeSelectOption><NativeSelectOption value="stand-up">Stand-up</NativeSelectOption>
              </NativeSelect></div>
            <div className="grid gap-2"><Label htmlFor="city">City</Label>
              <NativeSelect id="city" className="w-full" value={draft.city} onChange={e => update('city', e.target.value)}>
                <NativeSelectOption value="">All cities</NativeSelectOption>{cities.map(city => <NativeSelectOption key={city}>{city}</NativeSelectOption>)}
              </NativeSelect></div>
            <div className="grid gap-2"><Label htmlFor="dateFrom">From (UTC)</Label>
              <Input id="dateFrom" type="date" value={draft.dateFrom} onChange={e => update('dateFrom', e.target.value)} /></div>
            <div className="grid gap-2"><Label htmlFor="dateTo">To (UTC)</Label>
              <Input id="dateTo" type="date" value={draft.dateTo} onChange={e => update('dateTo', e.target.value)} /></div>
          </div>
          {validation && <ErrorNotice message={validation} />}
          <div className="flex gap-2"><Button type="submit">Apply filters</Button><Button type="button" variant="outline" onClick={reset}>Clear filters</Button></div>
        </form>
      </CardContent>
    </Card>
    {loading && <LoadingCards />}
    {error && <ErrorNotice message={error} retry={reload} />}
    {data && <div className="grid gap-4">
      <p className="text-sm text-muted-foreground" role="status">{data.shows.length} {data.shows.length === 1 ? 'show' : 'shows'} found</p>
      {data.shows.length === 0 && <Card><CardContent className="py-8 text-center">No shows match your filters.</CardContent></Card>}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {data.shows.map(show => <Card key={show.id}>
          <CardContent className="grid gap-4">
            <Badge variant="secondary" className="capitalize">{show.type}</Badge>
            <div><h2 className="text-lg font-semibold">{show.name}</h2><p className="text-sm text-muted-foreground">{show.city} · {formatDate(show.startsAt)}</p></div>
            <Button asChild variant="outline" className="w-full"><Link to={`/shows/${encodeURIComponent(show.id)}`} aria-label={`Choose seats for ${show.name}`}>Choose seats</Link></Button>
          </CardContent>
        </Card>)}
      </div>
    </div>}
  </section>
}
