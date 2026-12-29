$(document).ready( function(){

    var request_rates_chart = undefined; 

    $('#request_rates').submit(function(event){
        event.preventDefault();

        $form = $(this).get(0);

        if( !$form ) {
            // The form not found
            return;
        }

        data ={}

        data['action'] = 'get_rates';
        data['date_from'] = $form.date_from ? $form.date_from.value: '';
        data['date_to'] = $form.date_to ? $form.date_to.value : '';
        data['rate_type'] = $form.rate_type ? $form.rate_type.value : ''; 
        data['rate_id'] = $form.rate_id ? $form.rate_id.value : '';
        
        $.ajax({
            type: 'POST',
            url: AJAX_DATA.url,
            data: data,
            success: function( data ) {
                if( !request_rates_chart ) {
                    request_rates_chart = new Chart(
                        $('#cmfm_rates_rates_graph'), {
                            // The type of chart we want to create
                            type: 'line',
                            cubicInterpolationMode: 'monotone',
                            // The data for our dataset
                            data: {
                                labels:data.data.label.reverse(),
                                datasets: [{
                                    label: data.data.rate_name,
                                    borderColor: 'rgb(37, 41, 91)',
                                    backgroundColor: 'rgba(37, 41, 91, 0.5)',
                                    fill: true,
                                    data: data.data.values.reverse(),
                                    lineTension: 0
                                }]
                            },
                            // Configuration options go here
                            options: {
                                legend: {
                                    display: false
                                }
                            }
                        }
                    ); 
                } else {
                    request_rates_chart.data.datasets[0].data = data.data.values;
                    request_rates_chart.data.datasets[0].label = data.data.rate_name;
                    request_rates_chart.data.labels = data.data.label;

                    request_rates_chart.update();
                }
            }
        });
    });

});
